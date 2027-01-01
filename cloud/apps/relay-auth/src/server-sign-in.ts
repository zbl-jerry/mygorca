import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Context, Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { html } from 'hono/html'
import { z } from 'zod'

const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const binding = z.object({
  clientId: label,
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeChallengeMethod: z.literal('S256'),
  state: label,
  nonce: label,
  scope: z.string().regex(/^openid(?: (?:profile|email|offline_access))*$/),
  localProfileId: label,
  machineLabel: label,
  machinePlatform: z.enum(['macos', 'linux', 'windows']),
  previousUserId: label.optional(),
  previousEmail: label.optional(),
  linkOwnerUserIds: z.array(label).optional(),
  linkedBotNames: z.array(label).optional()
})
const claim = z.object({ requestId: z.string().length(43), claimToken: z.string().length(43) })
const decision = z.object({
  csrf: z.string(),
  secret: z.string().optional(),
  userCode: z.string(),
  decision: z.enum(['approve', 'deny'])
})
type Identity = { userId: string; email: string; name: string; avatarUrl?: string }
type Row = {
  id: string
  binding: string
  user_code: string
  status: 'pending' | 'denied' | 'approved' | 'expired'
  expires: number
  identity: string
  next_poll: number
  sealed_code: string | null
  code_hash: string | null
}
type Options = {
  db: DatabaseSync
  config: {
    issuer: string
    clientId: string
    serverClientId?: string
    upstream?: { keepSecretLogin?: boolean }
    secret: string
    email: string
    userId: string
  }
  token(): string
  hash(value: string): string
  equal(a: string, b: string): boolean
  seal(value: string): string
  unseal(value: string): string
  rate(
    c: Context,
    scope?: string,
    globalLimit?: number,
    limit?: number
  ): { limited: boolean; failure(): void }
  startUpstream(c: Context, params: object): Promise<Response>
  issueCode(
    params: {
      code_challenge: string
      nonce: string
      state: string
      redirect_uri: string
      local_profile_id: string
    },
    identity: Identity,
    expires: number
  ): string
}

export function installServerSignIn(app: Hono, options: Options) {
  const { db, config, token, hash, equal, seal, unseal, rate, startUpstream, issueCode } = options
  const serverId = config.serverClientId ?? 'orca-server'
  if (serverId === config.clientId) {
    throw new Error('Server and desktop client IDs must differ')
  }
  db.exec(`CREATE TABLE IF NOT EXISTS server_requests (
    id TEXT PRIMARY KEY, claim_hash TEXT NOT NULL, page_hash TEXT UNIQUE NOT NULL, user_code TEXT NOT NULL,
    binding TEXT NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    identity TEXT, next_poll INTEGER NOT NULL DEFAULT 0, code_hash TEXT UNIQUE, sealed_code TEXT
  );
  CREATE TRIGGER IF NOT EXISTS consume_server_code AFTER DELETE ON codes BEGIN
    UPDATE server_requests SET status='expired',sealed_code=NULL,code_hash=NULL WHERE code_hash=OLD.hash;
  END;`)
  const path = '/v1/server-sign-in/approve'
  const requests = '/v1/server-sign-in/requests'
  const secure = config.issuer.startsWith('https:')
  const cookie = secure ? '__Host-approval' : 'approval'
  const unavailable = (c: Context) =>
    c.text('This request is closed or expired. Start again on your host.', 410)
  const pending = (page: string) =>
    db
      .prepare("SELECT * FROM server_requests WHERE page_hash=? AND status='pending' AND expires>?")
      .get(hash(page), Date.now()) as Row | undefined
  const browserSession = (c: Context, page: string, identity?: Identity) => {
    const value = seal(JSON.stringify({ page, identity, salt: token() }))
    setCookie(c, cookie, value, { httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: 300 })
    return hash(value)
  }
  const confirm = (c: Context, page: string, identity?: Identity) => {
    const row = pending(page)
    if (!row) {
      return unavailable(c)
    }
    const host = binding.parse(JSON.parse(row.binding))
    const csrf = browserSession(c, page, identity)
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    )
    c.header('Referrer-Policy', 'strict-origin')
    return c.html(
      html`<!doctype html><title>Mygorca server sign-in</title>
        <h1>Authorize a server</h1>
        <p>Only approve a sign-in you started. Check the host and code against your terminal.</p>
        <p>Host (reported by request): <bdi>${host.machineLabel}</bdi> (${host.machinePlatform})</p>
        <p>Account: <bdi>${identity?.email ?? config.email}</bdi></p>
        ${
          host.previousUserId ||
          host.previousEmail ||
          host.linkOwnerUserIds?.length ||
          host.linkedBotNames?.length
            ? html`<p>
                This may change the account and affect linked bots. Previous account reported by the
                host: <bdi>${host.previousEmail ?? host.previousUserId ?? 'unknown'}</bdi>
              </p>`
            : ''
        }
        <p>Verification code: <strong>${row.user_code}</strong></p>
        <form action="${path}?page=${page}" method="post">
          <input type="hidden" name="csrf" value="${csrf}" />
          <input type="hidden" name="userCode" value="${row.user_code}" />
          ${identity ? '' : html`<label>Admin secret <input type="password" name="secret" required /></label>`}
          <button name="decision" value="deny">Deny</button>
          <button name="decision" value="approve">Approve sign-in</button>
        </form>`
    )
  }
  app.get('/v1/desktop/auth/clients/:clientId', (c) =>
    c.req.param('clientId') === serverId ? c.json({ clientId: serverId }) : c.notFound()
  )
  app.post(requests, async (c) => {
    const limit = rate(c, 'server-start', 300, 30)
    if (limit.limited) {
      return c.json({ error: 'rate_limited' }, 429)
    }
    limit.failure()
    const input = binding.safeParse(await c.req.json().catch(() => null))
    if (!input.success || input.data.clientId !== serverId) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    const requestId = token(),
      claimToken = token(),
      page = token()
    const userCode = randomBytes(4)
      .toString('hex')
      .toUpperCase()
      .replace(/^(.{4})/, '$1-')
    db.prepare(
      'INSERT INTO server_requests (id,claim_hash,page_hash,user_code,binding,expires) VALUES (?,?,?,?,?,?)'
    ).run(
      requestId,
      hash(claimToken),
      hash(page),
      userCode,
      JSON.stringify(input.data),
      Date.now() + 300_000
    )
    return c.json(
      {
        requestId,
        claimToken,
        userCode,
        verificationUrl: `${config.issuer}${path}?page=${page}`,
        intervalSeconds: 5,
        expiresInSeconds: 300
      },
      201
    )
  })
  app.get(path, (c) => {
    const page = c.req.query('page') ?? ''
    if (!pending(page)) {
      return unavailable(c)
    }
    if (
      config.upstream &&
      !(config.upstream.keepSecretLogin && c.req.query('secret_login') === 'true')
    ) {
      return startUpstream(c, { serverPage: page, browser: browserSession(c, page) })
    }
    return confirm(c, page)
  })
  app.post(path, async (c) => {
    const page = c.req.query('page') ?? ''
    const form = decision.safeParse(await c.req.parseBody().catch(() => null))
    const browser = getCookie(c, cookie)
    if (
      c.req.header('origin') !== config.issuer ||
      !form.success ||
      !browser ||
      !equal(hash(browser), form.data.csrf)
    ) {
      return c.json({ error: 'invalid_request' }, 403)
    }
    let session: { page: string; identity?: Identity }
    try {
      session = JSON.parse(unseal(browser))
    } catch {
      return c.json({ error: 'invalid_request' }, 403)
    }
    if (session.page !== page) {
      return c.json({ error: 'invalid_request' }, 403)
    }
    const row = pending(page)
    if (!row) {
      return unavailable(c)
    }
    const check = rate(c, 'server-code')
    if (check.limited) {
      return c.json({ error: 'rate_limited' }, 429)
    }
    if (!equal(row.user_code, form.data.userCode)) {
      check.failure()
      return c.json({ error: 'invalid_code' }, 403)
    }
    let identity = session.identity
    if (!identity) {
      const limit = rate(c)
      if (limit.limited) {
        return c.json({ error: 'rate_limited' }, 429)
      }
      if (
        !config.secret ||
        (config.upstream && !config.upstream.keepSecretLogin) ||
        !equal(form.data.secret ?? '', config.secret)
      ) {
        limit.failure()
        return c.json({ error: 'invalid_credentials' }, 401)
      }
      identity = { userId: config.userId, email: config.email, name: '' }
    }
    const status = form.data.decision === 'approve' ? 'approved' : 'denied'
    const changed = db
      .prepare(
        "UPDATE server_requests SET identity=?,status=? WHERE id=? AND status='pending' AND expires>?"
      )
      .run(JSON.stringify(identity), status, row.id, Date.now())
    return changed.changes ? c.text(`Sign-in ${status}. You can close this page.`) : unavailable(c)
  })
  const lookup = async (c: Context) => {
    const input = claim.safeParse(await c.req.json().catch(() => null))
    if (!input.success) {
      return
    }
    return db
      .prepare('SELECT * FROM server_requests WHERE id=? AND claim_hash=?')
      .get(input.data.requestId, hash(input.data.claimToken)) as Row | undefined
  }
  const expire = (id: string) => {
    db.prepare("UPDATE server_requests SET status='expired',sealed_code=NULL WHERE id=?").run(id)
    db.prepare(
      'DELETE FROM codes WHERE hash=(SELECT code_hash FROM server_requests WHERE id=?)'
    ).run(id)
  }
  function atomic<T>(fn: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  app.post(`${requests}/close`, async (c) => {
    const row = await lookup(c)
    if (!row) {
      return c.json({ error: 'not_found' }, 404)
    }
    atomic(() => expire(row.id))
    return c.json({ ok: true })
  })
  app.post(`${requests}/poll`, async (c) => {
    const limit = rate(c, 'server-poll', 6000, 600)
    if (limit.limited) {
      return c.json({ status: 'slow_down', intervalSeconds: 10 })
    }
    limit.failure()
    const found = await lookup(c)
    if (!found) {
      return c.json({ error: 'not_found' }, 404)
    }
    return atomic(() => {
      const row = db.prepare('SELECT * FROM server_requests WHERE id=?').get(found.id) as
        | Row
        | undefined
      if (!row) {
        return c.json({ status: 'expired' })
      }
      const now = Date.now()
      if (row.expires <= now || JSON.parse(row.binding).clientId !== serverId) {
        expire(row.id)
        return c.json({ status: 'expired' })
      }
      if (row.status === 'expired' || row.status === 'denied') {
        return c.json({ status: row.status })
      }
      if (row.next_poll > now) {
        return c.json({ status: 'slow_down', intervalSeconds: 5 })
      }
      db.prepare('UPDATE server_requests SET next_poll=? WHERE id=?').run(now + 5000, row.id)
      if (row.status === 'pending') {
        return c.json({ status: 'pending' })
      }
      const redirectUri = `${config.issuer}${path}`
      if (row.sealed_code) {
        try {
          return c.json({ status: 'approved', code: unseal(row.sealed_code), redirectUri })
        } catch {
          expire(row.id)
          return c.json({ status: 'expired' })
        }
      }
      const host = binding.parse(JSON.parse(row.binding))
      const code = issueCode(
        {
          code_challenge: host.codeChallenge,
          nonce: host.nonce,
          state: host.state,
          redirect_uri: redirectUri,
          local_profile_id: host.localProfileId
        },
        JSON.parse(row.identity),
        row.expires
      )
      db.prepare('UPDATE server_requests SET sealed_code=?,code_hash=? WHERE id=?').run(
        seal(code),
        hash(code),
        row.id
      )
      return c.json({ status: 'approved', code, redirectUri })
    })
  })
  return {
    confirm,
    matchesBrowser: (c: Context, saved: { browser: string }) =>
      equal(hash(getCookie(c, cookie) ?? ''), saved.browser)
  }
}
