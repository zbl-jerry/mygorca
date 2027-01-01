import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  exportJWK,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  exportPKCS8,
  calculateJwkThumbprint
} from 'jose'
import { upstreamOidc, type UpstreamConfig } from './upstream-oidc.js'

export type Config = {
  serverClientId?: string
  issuer: string
  clientId: string
  secret: string
  email: string
  userId: string
  upstream?: UpstreamConfig
  dataDir: string
  signingKey?: string
  previousPublicKey?: string
  trustProxy?: boolean
}
export type Identity = { userId: string; email: string; name: string; avatarUrl?: string }
export type StoredIdentity = {
  user_id: string | null
  email: string | null
  name: string | null
  email_verified: number | null
  avatar_url: string | null
}
export type Session = StoredIdentity & {
  id: string
  profile: string
  expires: number
  revoked: number
}
export type AuthorizationCode = StoredIdentity & {
  challenge: string
  nonce: string
  state: string
  redirect: string
  profile: string
  expires: number
}

export async function createAuthState(config: Config) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const keyPath = join(config.dataDir, 'signing-key.pem')
  let pem = config.signingKey
  if (!pem) {
    if (!existsSync(keyPath)) {
      const pair = await generateKeyPair('ES256', { extractable: true })
      const temporary = join(config.dataDir, `.signing-key-${randomUUID()}.tmp`)
      try {
        writeFileSync(temporary, await exportPKCS8(pair.privateKey), { mode: 0o600, flag: 'wx' })
        renameSync(temporary, keyPath)
      } finally {
        rmSync(temporary, { force: true })
      }
    }
    pem = readFileSync(keyPath, 'utf8')
  }
  const privateKey = await importPKCS8(pem, 'ES256', { extractable: true })
  const privateJwk = await exportJWK(privateKey)
  const { d: _d, ...publicJwk } = privateJwk
  const kid = await calculateJwkThumbprint(publicJwk)
  const keys = [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }]
  if (config.previousPublicKey) {
    const previous = await exportJWK(
      await importSPKI(config.previousPublicKey, 'ES256', { extractable: true })
    )
    keys.push({
      ...previous,
      kid: await calculateJwkThumbprint(previous),
      alg: 'ES256',
      use: 'sig'
    })
  }
  const db = new DatabaseSync(join(config.dataDir, 'sessions.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, challenge TEXT NOT NULL, nonce TEXT NOT NULL, state TEXT NOT NULL, redirect TEXT NOT NULL, profile TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, profile TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS signed_in_profiles (
      user_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      local_profile TEXT NOT NULL,
      profile TEXT NOT NULL UNIQUE,
      PRIMARY KEY (user_id, machine_id, local_profile)
    );
    CREATE TABLE IF NOT EXISTS refresh (hash TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS access (hash TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), expires INTEGER NOT NULL);`)
  const columns = db.prepare('PRAGMA table_info(refresh)').all() as { name: string }[]
  if (!columns.some((column) => column.name === 'rotated_at')) {
    db.exec('ALTER TABLE refresh ADD COLUMN rotated_at INTEGER')
  }
  if (!columns.some((column) => column.name === 'successor')) {
    db.exec('ALTER TABLE refresh ADD COLUMN successor TEXT')
  }
  for (const table of ['codes', 'sessions']) {
    const fields = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    for (const field of ['user_id', 'email', 'name', 'email_verified', 'avatar_url']) {
      if (!fields.some((column) => column.name === field)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} TEXT`)
      }
    }
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS upstream_states (hash TEXT PRIMARY KEY, params TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL)'
  )
  const insertSession = db.prepare(
    'INSERT INTO sessions (id,profile,expires,revoked,user_id,email,name,email_verified,avatar_url) VALUES (?,?,?,?,?,?,?,?,?)'
  )
  const persistSession = (session: Session) =>
    insertSession.run(
      session.id,
      session.profile,
      session.expires,
      session.revoked,
      session.user_id,
      session.email,
      session.name,
      session.email_verified,
      session.avatar_url
    )
  const upstream =
    config.upstream &&
    upstreamOidc(config.upstream, `${config.issuer}/v1/desktop/auth/upstream/callback`)
  const encryptionKey = createHash('sha256')
    .update('orca-refresh-replay:')
    .update(config.secret || pem)
    .digest()
  const approvalKey = createHash('sha256').update('mygorca-server-approval:').update(pem).digest()
  const seal = (value: string, key: Buffer = encryptionKey) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')
  }
  const unseal = (value: string, key: Buffer = encryptionKey) => {
    const bytes = Buffer.from(value, 'base64url'),
      decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
  }
  return { db, privateKey, kid, keys, upstream, approvalKey, persistSession, seal, unseal }
}

export type AuthInfo = {
  cloud: {
    cloudProfileId: string
    userId: string
    email: string
    displayName?: string
    avatarUrl?: string
    linkedAt: number
  }
  organizations: []
  capabilities: { flags: { 'relay.use': true; 'relay.oneLink': true }; refreshedAt: number }
}
export type IssuedSession = AuthInfo & {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export type AuthState = Awaited<ReturnType<typeof createAuthState>>
