import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, jwtVerify } from 'jose'
import { expect, it } from 'vitest'
import { upstreamOidc } from './upstream-oidc.js'
import { createService } from './service.js'

it('authenticates upstream users and rejects invalid identity tokens and state', async () => {
  const key = await generateKeyPair('ES256')
  const jwk = { ...(await exportJWK(key.publicKey)), kid: 'provider', alg: 'ES256' }
  let issuer = '',
    nonce = '',
    variant = 'valid'
  let picture: unknown = 'https://images.example.com/alice.png?size=72'
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/realms/orca/.well-known/openid-configuration') {
      return res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer.replace(/\/$/, '')}/authorize`,
          token_endpoint: `${issuer.replace(/\/$/, '')}/token`,
          jwks_uri: `${issuer.replace(/\/$/, '')}/keys`,
          userinfo_endpoint: `${issuer.replace(/\/$/, '')}/userinfo`
        })
      )
    }
    if (req.url === '/realms/orca/keys') {
      return res.end(JSON.stringify({ keys: [jwk] }))
    }
    if (req.url === '/realms/orca/userinfo' && variant.includes('userinfo_failure')) {
      res.statusCode = 503
      return res.end('{}')
    }
    if (req.url === '/realms/orca/userinfo' && variant.startsWith('verify_')) {
      const email =
        variant === 'verify_absent'
          ? undefined
          : variant === 'verify_other'
            ? 'other@example.com'
            : 'Alice@example.com'
      return res.end(JSON.stringify({ sub: 'alice', email, email_verified: true }))
    }
    if (req.url === '/realms/orca/userinfo') {
      return res.end(
        JSON.stringify({
          sub: 'alice',
          email: 'alice@example.com',
          picture: 'https://images.example.com/user-info.png',
          ...(variant === 'userinfo_verified' || variant === 'userinfo_denied'
            ? { email_verified: true }
            : {})
        })
      )
    }
    if (req.url === '/realms/orca/token') {
      const claims = {
        picture,
        azp:
          variant === 'multi_correct_azp'
            ? 'desktop-provider'
            : variant === 'multi_wrong_azp'
              ? 'wrong'
              : undefined,
        nonce: variant === 'nonce' ? 'wrong' : nonce,
        email: variant.startsWith('userinfo_')
          ? undefined
          : variant === 'email'
            ? 'other@example.com'
            : variant === 'domain'
              ? 'alice@wrong.test'
              : variant === 'unicode'
                ? 'alice@Kelvin.test'
                : 'alice@example.com',
        email_verified:
          variant === 'missing_verified' || variant.startsWith('verify_')
            ? undefined
            : variant === 'string_verified'
              ? 'false'
              : variant !== 'unverified' && variant !== 'userinfo_denied',
        name: variant.includes('userinfo_failure') ? undefined : 'Alice'
      }
      let idToken = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'ES256', kid: 'provider' })
        .setIssuer(variant === 'issuer' ? 'https://wrong.example' : issuer)
        .setAudience(
          variant === 'audience'
            ? 'wrong'
            : variant.startsWith('multi_')
              ? ['desktop-provider', 'another']
              : 'desktop-provider'
        )
        .setSubject('alice')
        .setIssuedAt()
        .setExpirationTime(variant === 'expired' ? '1 second ago' : '5 minutes')
        .sign(key.privateKey)
      if (variant === 'none') {
        idToken = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${idToken.split('.')[1]}.`
      }
      return res.end(JSON.stringify({ id_token: idToken, access_token: 'access' }))
    }
    res.statusCode = 404
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('missing address')
  }
  issuer = `http://127.0.0.1:${address.port}/realms/orca/`
  const dir = mkdtempSync(join(tmpdir(), 'upstream-auth-'))
  const upstream = {
    issuer,
    clientId: 'desktop-provider',
    allowedEmails: ['alice@example.com'],
    allowedDomains: ['allowed.test', 'kelvin.test']
  }
  const service = await createService({
    issuer: 'https://auth.example',
    clientId: 'desktop',
    secret: '',
    email: '',
    userId: 'admin',
    dataDir: dir,
    upstream
  })
  try {
    const verifier = 'a'.repeat(43),
      redirectUri = 'http://127.0.0.1:1234/auth/callback'
    const query = new URLSearchParams({
      client_id: 'desktop',
      response_type: 'code',
      redirect_uri: redirectUri,
      nonce: 'desktop-nonce',
      state: 'desktop-state',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      local_profile_id: 'local'
    })
    const post = (path: string, data: object, access?: string) =>
      service.app.request(`/v1/desktop/auth/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(access ? { authorization: `Bearer ${access}` } : {})
        },
        body: JSON.stringify(data)
      })
    let addressNumber = 0
    const requestFromClient = (url: string) =>
      service.app.request(
        url,
        {},
        { incoming: { socket: { remoteAddress: `192.0.2.${++addressNumber}` } } }
      )
    const start = async () => {
      const response = await requestFromClient(`/v1/desktop/auth/authorize?${query}`)
      expect(response.status).toBe(303)
      const url = new URL(response.headers.get('location')!)
      nonce = url.searchParams.get('nonce')!
      return url.searchParams.get('state')!
    }
    const approval = await service.app.request('/v1/server-sign-in/requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'orca-server',
        codeChallenge: query.get('code_challenge'),
        codeChallengeMethod: 'S256',
        state: 'state',
        nonce: 'nonce',
        scope: 'openid',
        machineLabel: 'host',
        machinePlatform: 'macos',
        localProfileId: 'local'
      })
    })
    const { verificationUrl, userCode, requestId, claimToken } = (await approval.json()) as {
      verificationUrl: string
      userCode: string
      requestId: string
      claimToken: string
    }
    const begin = await service.app.request(verificationUrl)
    const provider = new URL(begin.headers.get('location')!)
    nonce = provider.searchParams.get('nonce')!
    const page = await service.app.request(
      `/v1/desktop/auth/upstream/callback?state=${provider.searchParams.get('state')}&code=provider-code`,
      { headers: { cookie: begin.headers.get('set-cookie')!.split(';')[0]! } }
    )
    const form = await page.text()
    expect(form).toContain('alice@example.com')
    const confirmed = await service.app.request(verificationUrl, {
      method: 'POST',
      headers: {
        cookie: page.headers.get('set-cookie')!.split(';')[0]!,
        origin: 'https://auth.example',
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        csrf: /name="csrf" value="([^"]+)"/.exec(form)![1]!,
        userCode,
        decision: 'approve'
      })
    })
    expect(confirmed.status).toBe(200)
    const poll = await service.app.request('/v1/server-sign-in/requests/poll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, claimToken })
    })
    const grant = (await poll.json()) as { code: string; redirectUri: string }
    const authorized = await post('session', {
      ...grant,
      codeVerifier: verifier,
      nonce: 'nonce',
      state: 'state',
      localProfileId: 'local'
    })
    expect(await authorized.json()).toMatchObject({ cloud: { email: 'alice@example.com' } })
    const callback = (state: string) =>
      requestFromClient(
        `/v1/desktop/auth/upstream/callback?${new URLSearchParams({ state, code: 'provider-code' })}`
      )
    const state = await start(),
      login = await callback(state)
    expect(login.status).toBe(303)
    expect(new URL(login.headers.get('location')!).searchParams.get('code')).toBeTruthy()
    expect(new URL(login.headers.get('location')!).searchParams.has('error')).toBe(false)
    expect((await callback(state)).status).toBe(401)
    type Session = {
      accessToken: string
      refreshToken: string
      cloud: { userId: string; email: string; cloudProfileId: string; avatarUrl?: string }
    }
    const redeem = async (location: URL) => {
      const response = await post('session', {
        code: location.searchParams.get('code'),
        codeVerifier: verifier,
        nonce: 'desktop-nonce',
        state: 'desktop-state',
        redirectUri,
        localProfileId: 'local'
      })
      expect(response.status).toBe(200)
      return (await response.json()) as Session
    }
    const session = await redeem(new URL(login.headers.get('location')!))
    const expectedUser = `${createHash('sha256').update(issuer).digest('base64url')}:alice`
    expect(session.cloud).toMatchObject({
      userId: expectedUser,
      email: 'alice@example.com',
      avatarUrl: 'https://images.example.com/alice.png?size=72'
    })
    const hostKey = Buffer.alloc(32),
      host = createHash('sha256').update(hostKey).digest('base64url').slice(0, 16)
    const minted = (await (
      await post(
        'relay-token',
        { relayHostId: host, hostPublicKeyB64: hostKey.toString('base64') },
        session.accessToken
      )
    ).json()) as { relayToken: string }
    const keys = (await (await service.app.request('/.well-known/jwks.json')).json()) as {
      keys: []
    }
    expect((await jwtVerify(minted.relayToken, createLocalJWKSet(keys))).payload).toMatchObject({
      sub: expectedUser,
      prof: session.cloud.cloudProfileId
    })
    const refreshed = (await (
      await post('refresh', { refreshToken: session.refreshToken })
    ).json()) as typeof session
    expect(refreshed.cloud).toMatchObject({
      userId: expectedUser,
      avatarUrl: 'https://images.example.com/alice.png?size=72'
    })
    const db = new DatabaseSync(join(dir, 'sessions.sqlite'))
    db.exec('UPDATE sessions SET expires=4102444800000')
    const profile = (await (
      await post('profile', { refreshToken: refreshed.refreshToken }, refreshed.accessToken)
    ).json()) as typeof session
    expect(profile.cloud).toMatchObject({
      userId: expectedUser,
      email: 'alice@example.com',
      displayName: 'Alice',
      avatarUrl: 'https://images.example.com/alice.png?size=72'
    })
    const expiry = db.prepare('SELECT expires FROM sessions ORDER BY rowid').all() as {
      expires: number
    }[]
    expect(expiry[1]?.expires).toBe(4102444800000)
    db.close()
    const recreated = (await (
      await post('refresh', { refreshToken: profile.refreshToken })
    ).json()) as Session
    expect(recreated.cloud.avatarUrl).toBe('https://images.example.com/alice.png?size=72')
    variant = 'valid'
    for (picture of [
      'http://images.example.com/alice.png',
      'https://user:secret@images.example.com/alice.png',
      'https://images.example.com/alice.png#fragment',
      `https://images.example.com/${'a'.repeat(2048)}`,
      { url: 'https://images.example.com/alice.png' },
      undefined
    ]) {
      const signedIn = await redeem(
        new URL((await callback(await start())).headers.get('location')!)
      )
      expect(signedIn.cloud).not.toHaveProperty('avatarUrl')
    }
    variant = 'userinfo_verified'
    const usingUserInfo = await redeem(
      new URL((await callback(await start())).headers.get('location')!)
    )
    expect(usingUserInfo.cloud.avatarUrl).toBe('https://images.example.com/user-info.png')
    upstream.allowedEmails.splice(0)
    upstream.allowedDomains.splice(0, 2, 'other.test')
    expect((await post('refresh', { refreshToken: recreated.refreshToken })).status).toBe(401)
    expect(
      (await post('profile', { refreshToken: profile.refreshToken }, profile.accessToken)).status
    ).toBe(401)
    expect(
      (
        await post(
          'relay-token',
          { relayHostId: host, hostPublicKeyB64: hostKey.toString('base64') },
          profile.accessToken
        )
      ).status
    ).toBe(401)
    expect((await post('capabilities', {}, profile.accessToken)).status).toBe(401)
    expect(
      (await post('logout', { refreshToken: profile.refreshToken }, profile.accessToken)).status
    ).toBe(200)
    upstream.allowedEmails.push('alice@example.com')
    upstream.allowedDomains.splice(0, 1, 'allowed.test', 'kelvin.test')
    for (variant of [
      'nonce',
      'audience',
      'issuer',
      'expired',
      'unverified',
      'missing_verified',
      'verify_absent',
      'verify_other',
      'userinfo_denied',
      'string_verified',
      'email',
      'domain',
      'unicode',
      'none',
      'multi_missing_azp',
      'multi_wrong_azp',
      'userinfo_missing_verified'
    ]) {
      const rejected = await callback(await start())
      expect(rejected.status).toBe(303)
      const location = new URL(rejected.headers.get('location')!)
      expect(location.origin).toBe('http://127.0.0.1:1234')
      expect(location.searchParams.get('error')).toBe('invalid_grant')
      expect(location.searchParams.get('state')).toBe('desktop-state')
    }
    for (variant of [
      'verify_match',
      'userinfo_verified',
      'multi_correct_azp',
      'optional_userinfo_failure'
    ]) {
      const response = await callback(await start())
      expect(response.status).toBe(303)
      const location = new URL(response.headers.get('location')!)
      expect(location.searchParams.get('code')).toBeTruthy()
      expect(location.searchParams.has('error')).toBe(false)
    }
    variant = 'userinfo_failure'
    const unavailable = new URL((await callback(await start())).headers.get('location')!)
    expect(unavailable.searchParams.get('error')).toBe('invalid_grant')
    expect((await callback('tampered')).status).toBe(401)
  } finally {
    service.close()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('requires an explicit unrestricted policy and refuses legacy sessions in upstream-only mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upstream-policy-'))
  const config = {
    issuer: 'https://auth.example',
    clientId: 'desktop',
    secret: 'a'.repeat(32),
    email: 'admin@example.com',
    userId: 'admin',
    dataDir: dir
  }
  const upstream = { issuer: 'https://id.example', clientId: 'provider' }
  try {
    await expect(createService({ ...config, upstream })).rejects.toThrow(
      'Upstream requires an allowlist or explicit allowAny'
    )
    const admin = await createService(config)
    const verifier = 'a'.repeat(43),
      redirectUri = 'http://127.0.0.1:1234/auth/callback'
    const query = new URLSearchParams({
      client_id: 'desktop',
      response_type: 'code',
      redirect_uri: redirectUri,
      nonce: 'nonce',
      state: 'state',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      local_profile_id: 'local'
    })
    const login = await admin.app.request(`/v1/desktop/auth/authorize?${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: config.secret })
    })
    const code = new URL(login.headers.get('location')!).searchParams.get('code')
    const result = await admin.app.request('/v1/desktop/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        codeVerifier: verifier,
        nonce: 'nonce',
        state: 'state',
        redirectUri,
        localProfileId: 'local'
      })
    })
    const session = (await result.json()) as { refreshToken: string }
    admin.close()
    const db = new DatabaseSync(join(dir, 'sessions.sqlite'))
    db.exec('UPDATE sessions SET user_id=NULL')
    db.close()
    const service = await createService({ ...config, upstream: { ...upstream, allowAny: true } })
    try {
      const refresh = await service.app.request('/v1/desktop/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken })
      })
      expect(refresh.status).toBe(401)
    } finally {
      service.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('uses discovery and explicit client authentication while retaining public clients', async () => {
  let methods: string[] | undefined
  let received: { authorization?: string; body: string } | undefined
  let issuer = ''
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/.well-known/openid-configuration') {
      return res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer.replace(/\/$/, '')}/authorize`,
          token_endpoint: `${issuer.replace(/\/$/, '')}/token`,
          jwks_uri: `${issuer.replace(/\/$/, '')}/keys`,
          token_endpoint_auth_methods_supported: methods
        })
      )
    }
    const chunks = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    received = { authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() }
    res.statusCode = 400
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('missing address')
  }
  issuer = `http://127.0.0.1:${address.port}`
  try {
    const exchange = async (
      clientSecret?: string,
      tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post'
    ) => {
      received = undefined
      await expect(
        upstreamOidc(
          { issuer, clientId: 'client:id', clientSecret, tokenEndpointAuthMethod },
          'https://auth.example/callback'
        ).exchange('code', 'verifier', 'nonce')
      ).rejects.toThrow()
      return received!
    }
    expect(await exchange('s e:c')).toEqual({
      authorization: 'Basic Y2xpZW50JTNBaWQ6cytlJTNBYw==',
      body: 'grant_type=authorization_code&code=code&redirect_uri=https%3A%2F%2Fauth.example%2Fcallback&code_verifier=verifier'
    })
    methods = ['client_secret_post']
    let result = await exchange('secret')
    expect(result.authorization).toBeUndefined()
    expect(new URLSearchParams(result.body).get('client_secret')).toBe('secret')
    result = await exchange('secret', 'client_secret_basic')
    expect(result.authorization).toBe('Basic Y2xpZW50JTNBaWQ6c2VjcmV0')
    methods = ['client_secret_basic', 'client_secret_post']
    expect((await exchange('secret')).authorization).toBe('Basic Y2xpZW50JTNBaWQ6c2VjcmV0')
    result = await exchange('secret', 'client_secret_post')
    expect(new URLSearchParams(result.body).get('client_secret')).toBe('secret')
    result = await exchange()
    expect(result.authorization).toBeUndefined()
    expect(new URLSearchParams(result.body).get('client_secret')).toBeNull()
    expect(new URLSearchParams(result.body).get('client_id')).toBe('client:id')
  } finally {
    server.close()
  }
})
