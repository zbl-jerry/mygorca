import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { SignJWT } from 'jose'
import { z } from 'zod'
import type { Hono, Context } from 'hono'
import type {
  AuthInfo,
  AuthState,
  Config,
  IssuedSession,
  Session,
  AuthorizationCode
} from './service-state.js'

const str = z.string().min(1).max(2048)
const accessTtl = 15 * 60_000
const refreshTtl = 30 * 86400_000
const credentials = z.object({ refreshToken: str })
const machineId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,64}$/)
  .optional()

export type SessionRouteDeps = {
  app: Hono
  db: DatabaseSync
  config: Config
  privateKey: AuthState['privateKey']
  kid: string
  token(): string
  hash(value: string): string
  equal(a: string, b: string): boolean
  bearer(header?: string): string
  seal(value: string): string
  unseal(value: string): string
  info(s: Session): AuthInfo
  issue(s: Session): IssuedSession
  fail(error: string, status?: 400 | 401 | 403 | 429 | 501 | 503): Response
  body(request: Request): Promise<unknown>
  getSession(raw: string): Session | undefined
  identityAllowed(s: Session): boolean
  rate(
    c: Context,
    scope?: string,
    globalLimit?: number,
    limit?: number
  ): { limited: boolean; failure(): void }
  audit(reason: string): void
  persistSession(session: Session): void
}

export function registerSessionRoutes(deps: SessionRouteDeps) {
  const {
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
  } = deps
  const stableProfile = (userId: string, installationId: string, localProfile: string): string => {
    db.prepare(`INSERT INTO signed_in_profiles VALUES (?,?,?,?)
      ON CONFLICT (user_id, machine_id, local_profile) DO NOTHING`).run(
      userId,
      installationId,
      localProfile,
      randomUUID()
    )
    const row = db
      .prepare(`SELECT profile FROM signed_in_profiles
      WHERE user_id=? AND machine_id=? AND local_profile=?`)
      .get(userId, installationId, localProfile) as { profile: string }
    return row.profile
  }
  app.post('/v1/desktop/auth/session', async (c) => {
    const raw = await body(c.req.raw)
    const code = z.object({ code: str }).safeParse(raw)
    const row = code.success
      ? (db.prepare('DELETE FROM codes WHERE hash=? RETURNING *').get(hash(code.data.code)) as
          | AuthorizationCode
          | undefined)
      : undefined
    const input = z
      .object({
        code: str,
        codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
        nonce: str,
        state: str,
        redirectUri: str,
        localProfileId: str,
        machineId
      })
      .safeParse(raw)
    if (!input.success) {
      return fail('invalid_request')
    }
    const p = input.data
    if (
      !row ||
      row.expires <= Date.now() ||
      !equal(row.challenge, hash(p.codeVerifier)) ||
      !equal(row.nonce, p.nonce) ||
      !equal(row.state, p.state) ||
      row.redirect !== p.redirectUri ||
      row.profile !== p.localProfileId
    ) {
      return fail('invalid_grant', 401)
    }
    const s: Session = {
      id: randomUUID(),
      profile: randomUUID(),
      expires: Date.now() + refreshTtl,
      revoked: 0,
      user_id: row.user_id,
      email: row.email,
      name: row.name,
      avatar_url: row.avatar_url,
      email_verified: row.email_verified === null ? null : Number(row.email_verified)
    }
    if (!identityAllowed(s)) {
      audit('session_identity_denied')
      return fail('invalid_grant', 401)
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (p.machineId) {
        s.profile = stableProfile(s.user_id ?? config.userId, p.machineId, row.profile)
      }
      persistSession(s)
      const result = issue(s)
      db.exec('COMMIT')
      return c.json(result)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  })
  app.post('/v1/desktop/auth/refresh', async (c) => {
    const input = credentials.safeParse(await body(c.req.raw))
    if (!input.success) {
      return fail('invalid_request')
    }
    db.exec('BEGIN IMMEDIATE')
    const rejectRefresh = () => {
      db.exec('COMMIT')
      return fail('invalid_refresh_token', 401)
    }
    try {
      const row = db
        .prepare(
          'SELECT s.*, r.used, r.rotated_at, r.successor FROM refresh r JOIN sessions s ON s.id=r.session WHERE r.hash=?'
        )
        .get(hash(input.data.refreshToken)) as
        | (Session & { used: number; rotated_at: number | null; successor: string | null })
        | undefined
      if (!row || row.revoked || row.expires <= Date.now()) {
        return rejectRefresh()
      }
      if (!identityAllowed(row)) {
        audit('session_identity_denied')
        return rejectRefresh()
      }
      if (row.used) {
        if (row.rotated_at !== null && row.rotated_at + 60_000 >= Date.now() && row.successor) {
          let next: string
          try {
            next = unseal(row.successor)
          } catch {
            audit('refresh_replay_unavailable')
            return rejectRefresh()
          }
          let successor = db
            .prepare('SELECT used, successor FROM refresh WHERE hash=? AND session=?')
            .get(hash(next), row.id) as { used: number; successor: string | null } | undefined
          while (successor?.used && successor.successor) {
            try {
              next = unseal(successor.successor)
            } catch {
              audit('refresh_replay_unavailable')
              return rejectRefresh()
            }
            successor = db
              .prepare('SELECT used, successor FROM refresh WHERE hash=? AND session=?')
              .get(hash(next), row.id) as typeof successor
          }
          if (successor && !successor.used) {
            const accessToken = token(),
              expiresAt = Date.now() + accessTtl
            db.prepare('INSERT INTO access VALUES (?,?,?)').run(
              hash(accessToken),
              row.id,
              expiresAt
            )
            db.exec('COMMIT')
            return c.json({ accessToken, refreshToken: next, expiresAt, ...info(row) })
          }
        }
        db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(row.id)
        audit('refresh_token_reuse')
        return rejectRefresh()
      }
      const result = issue(row)
      db.prepare('UPDATE refresh SET used=1, rotated_at=?, successor=? WHERE hash=?').run(
        Date.now(),
        seal(result.refreshToken),
        hash(input.data.refreshToken)
      )
      db.exec('COMMIT')
      return c.json(result)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
  app.post('/v1/desktop/auth/capabilities', (c) => {
    const s = getSession(bearer(c.req.header('authorization')))
    return s && identityAllowed(s) ? c.json(info(s)) : fail('unauthorized', 401)
  })
  app.post('/v1/desktop/auth/org', (c) =>
    getSession(bearer(c.req.header('authorization')))
      ? fail('organization_not_found', 403)
      : fail('unauthorized', 401)
  )
  app.post('/v1/desktop/auth/profile', async (c) => {
    const limit = rate(c, 'profile', 60, 10)
    if (limit.limited) {
      return fail('rate_limited', 429)
    }
    limit.failure()
    const authToken = bearer(c.req.header('authorization'))
    if (!authToken) {
      return fail('unauthorized', 401)
    }
    const input = z
      .object({ refreshToken: str, orgId: str.optional(), name: str.optional() })
      .safeParse(await body(c.req.raw))
    if (!input.success) {
      return fail('invalid_request')
    }
    if (input.data.orgId) {
      return fail('organization_not_found', 403)
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const s = getSession(authToken)
      if (!s) {
        db.exec('COMMIT')
        return fail('unauthorized', 401)
      }
      if (!identityAllowed(s)) {
        db.exec('COMMIT')
        audit('session_identity_denied')
        return fail('invalid_grant', 401)
      }
      const refresh = db
        .prepare('SELECT session FROM refresh WHERE hash=? AND used=0')
        .get(hash(input.data.refreshToken)) as { session: string } | undefined
      if (refresh?.session !== s.id) {
        db.exec('COMMIT')
        return fail('invalid_grant', 401)
      }
      const activeCount = (
        db
          .prepare(
            'SELECT COUNT(*) as count FROM sessions WHERE user_id IS ? AND revoked=0 AND expires>?'
          )
          .get(s.user_id, Date.now()) as { count: number }
      ).count
      if (activeCount >= 64) {
        db.exec('COMMIT')
        return fail('too_many_sessions', 429)
      }
      const next = { ...s, id: randomUUID(), profile: randomUUID(), revoked: 0 }
      persistSession(next)
      const result = issue(next)
      db.exec('COMMIT')
      return c.json(result)
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  })
  app.post('/v1/desktop/auth/logout', async (c) => {
    const s = getSession(bearer(c.req.header('authorization'))),
      input = credentials.safeParse(await body(c.req.raw))
    if (!s) {
      return fail('unauthorized', 401)
    }
    if (!input.success) {
      return fail('invalid_request')
    }
    const r = db
      .prepare('SELECT session FROM refresh WHERE hash=?')
      .get(hash(input.data.refreshToken)) as { session: string } | undefined
    if (r?.session !== s.id) {
      return fail('invalid_grant', 401)
    }
    db.prepare('UPDATE sessions SET revoked=1 WHERE id=?').run(s.id)
    return c.json({ ok: true })
  })
  app.post('/v1/desktop/auth/relay-token', async (c) => {
    const input = z
      .object({ relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/), hostPublicKeyB64: str })
      .safeParse(await body(c.req.raw))
    if (!input.success) {
      return fail('invalid_request')
    }
    const s = getSession(bearer(c.req.header('authorization')))
    if (!s || !identityAllowed(s)) {
      return fail('unauthorized', 401)
    }
    const raw = input.data.hostPublicKeyB64
    if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
      return fail('invalid_public_key')
    }
    const key = Buffer.from(raw, 'base64')
    if (key.length !== 32 || key.toString('base64') !== raw) {
      return fail('invalid_public_key')
    }
    const hostId = createHash('sha256').update(key).digest('base64url').slice(0, 16)
    if (!equal(hostId, input.data.relayHostId)) {
      return fail('host_id_mismatch')
    }
    const exp = Math.floor(Date.now() / 1000) + 300
    const relayToken = await new SignJWT({
      prof: s.profile,
      relayHostId: hostId,
      purpose: 'host-control'
    })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setSubject(s.user_id ?? config.userId)
      .setIssuer(config.issuer)
      .setAudience('orca-relay')
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(privateKey)
    const current = getSession(bearer(c.req.header('authorization')))
    if (!current || !identityAllowed(current)) {
      return fail('unauthorized', 401)
    }
    return c.json({ relayToken, expiresAt: exp * 1000 })
  })
  app.post('/v1/desktop/auth/connector-token', (c) =>
    getSession(bearer(c.req.header('authorization')))
      ? fail('connector_disabled', 501)
      : fail('unauthorized', 401)
  )
}
