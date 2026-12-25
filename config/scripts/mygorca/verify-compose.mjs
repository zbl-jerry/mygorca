import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'

const { ORCA_DOMAIN: domain, ORCA_AUTH_ADMIN_SECRET: secret } = process.env
const origin = `https://${domain}`
const auth = '/v1/desktop/auth'
const requests = '/v1/server-sign-in/requests'
const ca = readFileSync(0)
let phase = 'configuration'

async function call(path, expected, body, headers = {}) {
  const form = body instanceof URLSearchParams
  phase = `${body ? 'POST' : 'GET'} ${path.split('?')[0]} expected ${expected}`
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: new URL(origin).port,
        servername: 'localhost',
        ca,
        rejectUnauthorized: true,
        agent: false,
        signal: AbortSignal.timeout(10000),
        path,
        method: body ? 'POST' : 'GET',
        headers: {
          host: domain,
          ...(body && {
            'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json'
          }),
          ...headers
        }
      },
      resolve
    )
    req.on('error', reject)
    req.end(form ? body.toString() : JSON.stringify(body))
  })
  const content = await text(response)
  phase += ` received ${response.statusCode}`
  assert.equal(response.statusCode, expected)
  return { content, headers: response.headers }
}

async function post(path, body, token, status = 200) {
  const headers = token ? { authorization: `Bearer ${token}` } : {}
  return JSON.parse((await call(path, status, body, headers)).content)
}

async function decide(decision) {
  const codeVerifier = randomBytes(32).toString('base64url')
  const binding = {
    clientId: 'orca-server',
    codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    codeChallengeMethod: 'S256',
    scope: 'openid profile email offline_access',
    state: randomUUID(),
    nonce: randomUUID(),
    machineLabel: 'CI host',
    machinePlatform: 'linux',
    localProfileId: randomUUID()
  }
  const { requestId, claimToken, userCode, verificationUrl } = await post(
    requests,
    binding,
    undefined,
    201
  )
  const url = new URL(verificationUrl)
  assert(url.origin === origin && url.pathname === '/v1/server-sign-in/approve')
  const path = url.pathname + url.search
  const page = await call(path, 200)
  const cookie = page.headers['set-cookie']?.[0]?.split(';')[0]
  const csrf = page.content.match(/name="csrf" value="([^"]+)"/)?.[1]
  assert(cookie && csrf && page.content.includes(`<strong>${userCode}</strong>`))
  assert(!page.content.includes(claimToken))
  await call(path, 200, new URLSearchParams({ csrf, userCode, decision, secret }), {
    origin,
    cookie
  })
  const result = await post(`${requests}/poll`, { requestId, claimToken })
  if (decision === 'deny') {
    assert(result.status === 'denied' && !result.code)
    return
  }
  assert(result.status === 'approved' && result.redirectUri === origin + url.pathname)
  const exchange = {
    ...binding,
    codeVerifier,
    code: result.code,
    redirectUri: result.redirectUri,
    machineId: randomUUID()
  }
  const session = await post(`${auth}/session`, exchange)
  await post(`${auth}/session`, exchange, undefined, 401)
  return session
}

async function verify() {
  assert(/^localhost:\d{4,5}$/.test(domain) && process.env.ORCA_TLS === 'internal')
  assert(process.env.ORCA_AUTH_EMAIL === 'ci@example.invalid' && /^[a-f0-9]{96}$/.test(secret))
  assert(ca.length > 0)
  for (let attempt = 1; ; attempt++) {
    try {
      assert(JSON.parse((await call('/healthz', 200)).content).ok === true)
      const ready = JSON.parse((await call('/ready', 200)).content)
      assert(ready.ok === true && !ready.degraded)
      break
    } catch (error) {
      if (attempt === 8) {
        throw error
      }
      await delay(1000)
    }
  }
  await call('/v1/admin', 404)
  await call('/v1/admin/runtime-status', 404, {})
  const client = await call(`${auth}/clients/orca-server`, 200)
  assert(JSON.parse(client.content).clientId === 'orca-server')
  console.log('Verified local Caddy TLS, health, readiness, admin isolation and server client')
  await decide('deny')
  const session = await decide('approve')
  const initial = await post(`${auth}/capabilities`, {}, session.accessToken)
  assert(initial.capabilities.flags['relay.use'] === true)
  const refresh = { refreshToken: session.refreshToken }
  const rotated = await post(`${auth}/refresh`, refresh)
  assert(rotated.refreshToken && rotated.refreshToken !== session.refreshToken)
  assert(rotated.accessToken && rotated.accessToken !== session.accessToken)
  assert(
    session.cloud.cloudProfileId && rotated.cloud.cloudProfileId === session.cloud.cloudProfileId
  )
  const caps = await post(`${auth}/capabilities`, {}, rotated.accessToken)
  assert(caps.capabilities.flags['relay.use'] === true)
  console.log('Verified denial, approval, single-use exchange, refresh and Relay capability')
  const key = randomBytes(32)
  const relayHostId = createHash('sha256').update(key).digest('base64url').slice(0, 16)
  const host = { relayHostId, hostPublicKeyB64: key.toString('base64') }
  const assignment = { v: 1, relayHostId }
  await post('/v1/assign', assignment, undefined, 401)
  const { relayToken } = await post(`${auth}/relay-token`, host, rotated.accessToken)
  const result = await post('/v1/assign', assignment, relayToken)
  assert(
    result.v === 1 &&
      result.cellUrl === origin &&
      typeof result.lease === 'string' &&
      result.lease.length > 0
  )
  console.log('Verified anonymous assignment refusal and authenticated same-origin assignment')
  const next = { refreshToken: rotated.refreshToken }
  assert((await post(`${auth}/logout`, next, rotated.accessToken)).ok === true)
  for (const token of [session.accessToken, rotated.accessToken]) {
    await post(`${auth}/capabilities`, {}, token, 401)
    await post(`${auth}/relay-token`, host, token, 401)
  }
  await post(`${auth}/refresh`, refresh, undefined, 401)
  await post(`${auth}/refresh`, next, undefined, 401)
  console.log('Verified logout blocks both generations of access and refresh credentials')
}

verify().catch(() => {
  // Approval URLs and error bodies can carry credentials.
  console.error('Compose verification failed during', phase)
  process.exitCode = 1
})
