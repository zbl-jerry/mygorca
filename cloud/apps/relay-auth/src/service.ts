import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getConnInfo } from '@hono/node-server/conninfo'
import { z } from 'zod'
import { installServerSignIn } from './server-sign-in.js'
import { allowedEmail } from './upstream-oidc.js'
import { registerSessionRoutes } from './service-session-routes.js'
import {
  createAuthState,
  type AuthInfo,
  type Config,
  type Identity,
  type IssuedSession,
  type Session
} from './service-state.js'

const token = () => randomBytes(32).toString('base64url')
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const equal = (a: string, b: string) => timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))
const str = z.string().min(1).max(2048)
const accessTtl = 15 * 60_000

export async function createService(config: Config) {
  if (
    config.upstream &&
    !config.upstream.allowAny &&
    !(config.upstream.allowedEmails?.length || config.upstream.allowedDomains?.length)
  ) {
    throw new Error('Upstream requires an allowlist or explicit allowAny')
  }
  const { db, privateKey, kid, keys, upstream, approvalKey, persistSession, seal, unseal } =
    await createAuthState(config)
  const purge = () => {
    const now = Date.now()
    db.prepare('DELETE FROM codes WHERE expires<=?').run(now)
    db.prepare('DELETE FROM server_requests WHERE expires<=?').run(now - 300_000)
    db.prepare('DELETE FROM upstream_states WHERE expires<?').run(now)
    db.prepare('DELETE FROM access WHERE expires<?').run(now)
    db.prepare(
      'UPDATE refresh SET successor=NULL WHERE rotated_at<? AND successor IS NOT NULL'
    ).run(now - 60_000)
    db.prepare(
      'DELETE FROM refresh WHERE session IN (SELECT id FROM sessions WHERE expires<? OR revoked=1)'
    ).run(now)
    db.prepare(
      'DELETE FROM sessions WHERE (expires<? OR revoked=1) AND NOT EXISTS (SELECT 1 FROM access WHERE access.session=sessions.id)'
    ).run(now)
    for (const [ip, entries] of attempts) {
      if (!entries.some((t) => t > now - 60_000)) {
        attempts.delete(ip)
      }
    }
  }
  const app = new Hono()
  app.use('*', async (c, next) => {
    await next()
    c.header(
      'Cache-Control',
      c.req.path === '/.well-known/jwks.json' && c.res.ok ? 'public, max-age=300' : 'no-store'
    )
  })
  app.use(
    '*',
    bodyLimit({
      maxSize: 8192,
      onError: () => Response.json({ error: 'request_too_large' }, { status: 413 })
    })
  )
  const getSession = (raw: string): Session | undefined =>
    db
      .prepare(
        'SELECT s.* FROM access a JOIN sessions s ON s.id=a.session WHERE a.hash=? AND a.expires>? AND s.expires>? AND s.revoked=0'
      )
      .get(hash(raw), Date.now(), Date.now()) as Session | undefined
  const bearer = (header?: string) => /^Bearer ([^\s]+)$/.exec(header ?? '')?.[1] ?? ''
  const cloud = (s: Session) => ({
    cloudProfileId: s.profile,
    userId: s.user_id ?? config.userId,
    email: s.email ?? config.email,
    ...(s.name ? { displayName: s.name } : {}),
    ...(s.avatar_url ? { avatarUrl: s.avatar_url } : {}),
    linkedAt: Date.now()
  })
  const info = (s: Session): AuthInfo => ({
    cloud: cloud(s),
    organizations: [],
    capabilities: { flags: { 'relay.use': true, 'relay.oneLink': true }, refreshedAt: Date.now() }
  })
  const issue = (s: Session): IssuedSession => {
    const accessToken = token(),
      refreshToken = token(),
      expiresAt = Date.now() + accessTtl
    db.prepare('INSERT INTO access VALUES (?,?,?)').run(hash(accessToken), s.id, expiresAt)
    db.prepare('INSERT INTO refresh (hash,session,used) VALUES (?,?,0)').run(
      hash(refreshToken),
      s.id
    )
    return { accessToken, refreshToken, expiresAt, ...info(s) }
  }
  const body = async (request: Request) => {
    try {
      return await request.json()
    } catch {
      return null
    }
  }
  const fail = (error: string, status: 400 | 401 | 403 | 429 | 501 | 503 = 400) => {
    console.info(`relay-auth: reject_${error}`)
    return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
  const attempts = new Map<string, number[]>()
  const cleanup = setInterval(purge, 60_000)
  cleanup.unref()
  const authorize = z.object({
    client_id: str,
    response_type: z.literal('code'),
    redirect_uri: str,
    nonce: str,
    state: str,
    code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    code_challenge_method: z.literal('S256'),
    local_profile_id: str
  })
  const validAuth = (params: Record<string, string>) => {
    const parsed = authorize.safeParse(params)
    if (!parsed.success || parsed.data.client_id !== config.clientId) {
      return null
    }
    try {
      const u = new URL(parsed.data.redirect_uri)
      if (
        u.protocol !== 'http:' ||
        u.hostname !== '127.0.0.1' ||
        !u.port ||
        u.pathname !== '/auth/callback' ||
        u.search ||
        u.hash ||
        u.username ||
        u.password
      ) {
        return null
      }
    } catch {
      return null
    }
    return parsed.data
  }
  const issueCode = (
    params: Pick<
      NonNullable<ReturnType<typeof validAuth>>,
      'code_challenge' | 'nonce' | 'state' | 'redirect_uri' | 'local_profile_id'
    >,
    identity: Identity,
    expires: number
  ) => {
    const code = token()
    db.prepare(
      'INSERT INTO codes (hash,challenge,nonce,state,redirect,profile,expires,user_id,email,name,email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      hash(code),
      params.code_challenge,
      params.nonce,
      params.state,
      params.redirect_uri,
      params.local_profile_id,
      expires,
      identity.userId,
      identity.email,
      identity.name,
      identity.userId.startsWith(`${hash(config.upstream?.issuer ?? '')}:`) ? 1 : 0,
      identity.avatarUrl ?? null
    )
    return code
  }
  const completeLogin = (params: NonNullable<ReturnType<typeof validAuth>>, identity: Identity) => {
    const code = issueCode(params, identity, Date.now() + 300_000)
    const redirect = new URL(params.redirect_uri)
    redirect.searchParams.set('code', code)
    redirect.searchParams.set('state', params.state)
    return redirect.toString()
  }
  const audit = (reason: string) => console.info(`relay-auth: ${reason}`)
  const identityAllowed = (s: Session) => {
    if (!config.upstream) {
      return true
    }
    const prefix = `${hash(config.upstream.issuer)}:`
    if (s.user_id?.startsWith(prefix)) {
      return Number(s.email_verified) === 1 && !!s.email && allowedEmail(config.upstream, s.email)
    }
    return !!(
      config.upstream.keepSecretLogin &&
      config.secret &&
      (!s.user_id || s.user_id === config.userId)
    )
  }
  const rate = (c: Context, scope = 'login', globalLimit = 100, limit = 10) => {
    const now = Date.now()
    let address = 'unknown'
    try {
      address = getConnInfo(c).remote.address ?? 'unknown'
    } catch {}
    if (config.trustProxy) {
      const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
      if (forwarded && isIP(forwarded)) {
        address = forwarded
      }
    }
    const recent = (key: string) => (attempts.get(key) ?? []).filter((t) => t > now - 60_000)
    const key = `${scope}:ip:${address}`,
      globalKey = `${scope}:global`
    return {
      limited: recent(key).length >= limit || recent(globalKey).length >= globalLimit,
      failure: () => {
        const recordedAt = Date.now()
        for (const counter of Number.isFinite(globalLimit) ? [key, globalKey] : [key]) {
          attempts.set(counter, [
            ...(attempts.get(counter) ?? []).filter((t) => t > recordedAt - 60_000),
            recordedAt
          ])
        }
      }
    }
  }
  app.get('/healthz', (c) => c.json({ ok: true }))
  app.get('/.well-known/jwks.json', (c) => c.json({ keys }))
  const startUpstream = async (c: Context, params: object) => {
    if (!upstream) {
      return fail('invalid_request')
    }
    const limiter = rate(c, 'authorize', Infinity, 30)
    if (limiter.limited) {
      audit('authorize_rate_limited')
      return fail('rate_limited', 429)
    }
    limiter.failure()
    db.prepare('DELETE FROM upstream_states WHERE expires<=?').run(Date.now())
    const pending = db.prepare('SELECT COUNT(*) AS count FROM upstream_states').get() as {
      count: number
    }
    if (pending.count >= 10000) {
      audit('authorize_capacity')
      return fail('upstream_busy', 503)
    }
    const state = token(),
      verifier = token(),
      nonce = token()
    try {
      const url = await upstream.authorize(state, nonce, hash(verifier))
      const current = db.prepare('SELECT COUNT(*) AS count FROM upstream_states').get() as {
        count: number
      }
      if (current.count >= 10000) {
        audit('authorize_capacity')
        return fail('upstream_busy', 503)
      }
      db.prepare('INSERT INTO upstream_states VALUES (?,?,?,?,?)').run(
        hash(state),
        JSON.stringify(params),
        verifier,
        nonce,
        Date.now() + 300_000
      )
      c.header('Referrer-Policy', 'no-referrer')
      return c.redirect(url, 303)
    } catch {
      audit('upstream_unavailable')
      return fail('upstream_unavailable', 401)
    }
  }
  const approval = installServerSignIn(app, {
    db,
    config,
    token,
    hash,
    equal,
    rate,
    startUpstream,
    issueCode,
    seal: (value) => seal(value, approvalKey),
    unseal: (value) => unseal(value, approvalKey)
  })
  app.get('/v1/desktop/auth/authorize', async (c) => {
    const params = validAuth(c.req.query())
    if (!params) {
      return fail('invalid_request')
    }
    if (
      upstream &&
      !(config.upstream?.keepSecretLogin && config.secret && c.req.query('secret_login') === 'true')
    ) {
      return startUpstream(c, params)
    }
    c.header('Cache-Control', 'no-store')
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; form-action 'self' http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'"
    )
    return c.html(
      '<!doctype html><title>Orca sign in</title><h1>Orca sign in</h1><form method="post"><label>Admin secret <input type="password" name="secret" required autofocus></label><button>Sign in</button></form>'
    )
  })
  app.post('/v1/desktop/auth/authorize', async (c) => {
    const params = validAuth(c.req.query())
    if (!params) {
      return fail('invalid_request')
    }
    if (upstream && (!config.upstream?.keepSecretLogin || !config.secret)) {
      return fail('invalid_credentials', 401)
    }
    const limiter = rate(c)
    if (limiter.limited) {
      return fail('rate_limited', 429)
    }
    let form: Record<string, unknown>
    try {
      form = await c.req.parseBody()
    } catch {
      return fail('invalid_request')
    }
    if (typeof form.secret !== 'string' || !equal(form.secret, config.secret)) {
      limiter.failure()
      audit('secret_invalid')
      return fail('invalid_credentials', 401)
    }
    audit('secret_login_success')
    c.header('Referrer-Policy', 'no-referrer')
    return c.redirect(
      completeLogin(params, { userId: config.userId, email: config.email, name: '' }),
      303
    )
  })
  app.get('/v1/desktop/auth/upstream/callback', async (c) => {
    const limiter = rate(c, 'callback', Infinity)
    if (limiter.limited) {
      audit('callback_rate_limited')
      return fail('rate_limited', 429)
    }
    const state = c.req.query('state'),
      code = c.req.query('code')
    const row =
      state && state.length <= 2048
        ? (db.prepare('DELETE FROM upstream_states WHERE hash=? RETURNING *').get(hash(state)) as
            | { params: string; verifier: string; nonce: string; expires: number }
            | undefined)
        : undefined
    if (!upstream || !row || row.expires <= Date.now()) {
      limiter.failure()
      audit('callback_invalid_state')
      return fail('invalid_grant', 401)
    }
    const saved = JSON.parse(row.params)
    if (saved.serverPage) {
      if (
        c.req.query('error') ||
        !code ||
        code.length > 2048 ||
        !approval.matchesBrowser(c, saved)
      ) {
        return fail('invalid_grant', 401)
      }
      try {
        const identity = await upstream.exchange(code, row.verifier, row.nonce)
        return approval.confirm(c, saved.serverPage, identity)
      } catch {
        limiter.failure()
        return fail('invalid_grant', 401)
      }
    }
    let params: NonNullable<ReturnType<typeof validAuth>>
    try {
      const parsed = validAuth(saved)
      if (!parsed) {
        throw new Error('invalid_auth_params')
      }
      params = parsed
    } catch {
      limiter.failure()
      audit('callback_invalid_state')
      return fail('invalid_grant', 401)
    }
    const reject = (reason: string, cancelled = false) => {
      if (!cancelled) {
        limiter.failure()
      }
      audit(reason)
      const redirect = new URL(params.redirect_uri)
      redirect.searchParams.set('error', cancelled ? 'access_denied' : 'invalid_grant')
      redirect.searchParams.set('state', params.state)
      c.header('Referrer-Policy', 'no-referrer')
      return c.redirect(redirect.toString(), 303)
    }
    if (c.req.query('error')) {
      return reject('upstream_authorization_error', c.req.query('error') === 'access_denied')
    }
    if (!code || code.length > 2048) {
      return reject('callback_invalid_code')
    }
    try {
      const identity = await upstream.exchange(code, row.verifier, row.nonce)
      audit('upstream_login_success')
      c.header('Referrer-Policy', 'no-referrer')
      return c.redirect(completeLogin(params, identity), 303)
    } catch (error) {
      const known = [
        'invalid_identity',
        'invalid_authorized_party',
        'invalid_userinfo',
        'email_unverified',
        'email_not_allowed'
      ]
      return reject(
        error instanceof Error && known.includes(error.message)
          ? error.message
          : 'upstream_validation_failed'
      )
    }
  })
  registerSessionRoutes({
    app,
    db,
    config,
    privateKey,
    kid,
    token,
    hash,
    equal,
    bearer,
    seal,
    unseal,
    info,
    issue,
    fail,
    body,
    getSession,
    identityAllowed,
    rate,
    audit,
    persistSession
  })
  return {
    app,
    close: () => {
      clearInterval(cleanup)
      db.close()
    }
  }
}
