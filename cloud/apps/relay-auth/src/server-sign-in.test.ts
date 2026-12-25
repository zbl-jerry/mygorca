import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createService } from './service.js'

it('binds approval to its browser and claim, recovers lost codes across restart and makes exchange exclusive', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'relay-approval-'))
  const config = {
    dataDir,
    issuer: 'https://auth.example',
    clientId: 'orca-desktop',
    secret: 'x'.repeat(32),
    email: 'admin@example.com',
    userId: 'admin'
  }
  let service = await createService(config)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  try {
    const path = '/v1/server-sign-in/requests'
    const verifier = 'A'.repeat(43)
    const binding = {
      clientId: 'orca-server',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
      scope: 'openid profile email offline_access',
      state: 'state',
      nonce: 'nonce',
      machineLabel: '<script>host</script>',
      machinePlatform: 'linux',
      localProfileId: 'local'
    }
    const post = (url: string, body: object) =>
      service.app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
    expect((await service.app.request('/v1/desktop/auth/clients/orca-server')).status).toBe(200)
    expect((await service.app.request('/v1/desktop/auth/clients/orca-desktop')).status).toBe(404)
    expect((await post(path, { ...binding, clientId: 'orca-desktop' })).status).toBe(400)
    type Session = { accessToken: string; refreshToken: string; cloud: { cloudProfileId: string } }
    let first: Session | undefined
    for (const mode of ['approve', 'reauthenticate', 'switch-account', 'close', 'deny', 'expire']) {
      if (mode === 'switch-account') {
        service.close()
        config.userId = 'other-admin'
        service = await createService(config)
      }
      const start = await post(path, binding)
      expect(start.status).toBe(201)
      const { requestId, claimToken, userCode, verificationUrl } = (await start.json()) as Record<
        string,
        string
      >
      const claim = { requestId, claimToken }
      const poll = () => post(path + '/poll', claim)
      const close = () => post(path + '/close', claim)
      expect((await post(path + '/poll', { requestId, claimToken: 'y'.repeat(43) })).status).toBe(
        404
      )
      const page = await service.app.request(verificationUrl!)
      const cookie = page.headers.get('set-cookie')!.split(';')[0]!
      const form = await page.text()
      expect(form).not.toContain(claimToken)
      expect(form).not.toContain(binding.machineLabel)
      const csrf = /name="csrf" value="([^"]+)"/.exec(form)![1]!
      const submit = (origin = config.issuer) =>
        service.app.request(verificationUrl!, {
          method: 'POST',
          headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            csrf,
            userCode: userCode!,
            secret: config.secret,
            decision: mode === 'deny' ? 'deny' : 'approve'
          })
        })
      expect((await submit('https://evil.example')).status).toBe(403)
      expect(await (await poll()).json()).toEqual({ status: 'pending' })
      expect(await (await poll()).json()).toMatchObject({ status: 'slow_down' })
      clock.mockReturnValue(Date.now() + (mode === 'expire' ? 300_000 : 5000))
      if (mode === 'expire') {
        expect((await submit()).status).toBe(410)
        expect(await (await poll()).json()).toEqual({ status: 'expired' })
        continue
      }
      expect((await Promise.all([submit(), submit()])).map((r) => r.status).sort()).toEqual([
        200, 410
      ])
      const approved = (await (await poll()).json()) as {
        code: string
        redirectUri: string
        status: string
      }
      if (mode === 'deny') {
        expect(approved.status).toBe('denied')
        continue
      }
      expect(approved.status).toBe('approved')
      service.close()
      service = await createService(config)
      clock.mockReturnValue(Date.now() + 5000)
      expect(await (await poll()).json()).toEqual(approved)
      const exchange = () =>
        post('/v1/desktop/auth/session', {
          ...binding,
          ...approved,
          codeVerifier: verifier,
          machineId: 'server-installation-01',
          userId: 'admin'
        })
      if (mode === 'close') {
        expect((await close()).status).toBe(200)
        expect((await close()).status).toBe(200)
        expect((await exchange()).status).toBe(401)
      } else {
        const results = await Promise.all([exchange(), exchange()])
        expect(results.map((r) => r.status).sort()).toEqual([200, 401])
        const session = (await results.find((r) => r.ok)!.json()) as Session
        expect(session).toMatchObject({
          cloud: { userId: config.userId, cloudProfileId: expect.any(String) },
          capabilities: { flags: { 'relay.use': true, 'relay.oneLink': true } }
        })
        if (!first) {
          first = session
        } else if (mode === 'reauthenticate') {
          expect(session.cloud.cloudProfileId).toBe(first.cloud.cloudProfileId)
          expect(session.refreshToken).not.toBe(first.refreshToken)
          const logout = await service.app.request('/v1/desktop/auth/logout', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${first.accessToken}`,
              'content-type': 'application/json'
            },
            body: JSON.stringify({ refreshToken: first.refreshToken })
          })
          expect(logout.status).toBe(200)
          const refresh = (refreshToken: string) =>
            post('/v1/desktop/auth/refresh', { refreshToken })
          expect((await refresh(first.refreshToken)).status).toBe(401)
          expect((await refresh(session.refreshToken)).status).toBe(200)
        } else {
          expect(session.cloud.cloudProfileId).not.toBe(first.cloud.cloudProfileId)
        }
      }
      expect(await (await poll()).json()).toEqual({ status: 'expired' })
    }
  } finally {
    clock.mockRestore()
    service.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
