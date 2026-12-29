import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getSecretStore, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createOrcadSecretStore } from './credentials/orcad-secret-store'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../persistence/persistence-test-harness'
import { listen, type Cleanups } from '../network/node-env-proxy-fetch.test-fixture'
import { describeHostProxy, hostProxySnapshot } from '../network/host-proxy-status'
import { executionHostProxy } from '../network/execution-host-proxy'
import { manageMygoProxy, previewManualProxy, previewProxyTarget } from './mygo-proxy'

it('limits proxy probes to a single explicit origin outside official services', () => {
  expect(previewProxyTarget('https://EXAMPLE.test:443/')).toBe('https://example.test')
  expect(previewProxyTarget('http://[::1]:8080')).toBe('http://[::1]:8080')
  for (const target of [
    'https://relay.ONORCA.dev.:443/',
    'http://orca.dev',
    'https://user:secret@example.test',
    'https://example.test/secret/..',
    'https://example.test/?',
    'https://example.test/#',
    'https://example.test\n',
    'https://example.test:0',
    'https://example.test\\@hidden.test',
    'file:///tmp'
  ]) {
    expect(() => previewProxyTarget(target)).toThrow()
  }
})

it('seals manual credentials across restart and uses them only on the proxy hop', async () => {
  const original = getSecretStore()
  const cleanups: Cleanups = []
  testState.dir = mkdtempSync(join(tmpdir(), 'orcad-manual-proxy-'))
  try {
    let authorization: string | undefined
    const proxy = createServer((request, response) => {
      authorization = request.headers['proxy-authorization']
      response.writeHead(407).end()
    })
    const port = await listen(proxy, cleanups)
    const url = `http://alice:s%40cret@127.0.0.1:${port}`
    const secrets = createOrcadSecretStore()
    setSecretStore(secrets)
    expect(() => previewManualProxy(url)).toThrow('Host secret storage is unavailable')
    await secrets.prepare({
      keyDir: testState.dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef',
      isTemporaryKeyDir: () => false
    })
    const input = `${url}\n.internal.test`
    expect(previewManualProxy(input)).not.toMatch(/alice|cret/)
    await manageMygoProxy(createStore(), 'settings.proxyManual', input)
    await closeTestStores()
    expect(readPersistedStateJson()).not.toMatch(/alice|s%40cret/)
    const store = createStore()
    const env = executionHostProxy(store.getSettings())
    expect(env.HTTPS_PROXY).toBe(url)
    expect(env.NO_PROXY).toContain('.internal.test')
    const status = await manageMygoProxy(store, 'settings.proxyStatus', '')
    expect(status).toContain(`http://127.0.0.1:${port} (manual, authenticated)`)
    expect(status).not.toMatch(/alice|cret/)
    const probe = await manageMygoProxy(store, 'settings.proxyTest', 'http://target.test')
    expect(probe).toContain(`Proxy: http://127.0.0.1:${port}\nHTTP 407`)
    expect(probe).not.toMatch(/alice|cret/)
    expect(authorization).toBe('Basic YWxpY2U6c0BjcmV0')
    await cleanups.pop()?.()
    const refused = await manageMygoProxy(store, 'settings.proxyTest', 'http://target.test')
    expect(refused).toContain(`Proxy: http://127.0.0.1:${port}\nConnection refused`)
    await manageMygoProxy(store, 'settings.proxy', 'disabled')
    expect(executionHostProxy(store.getSettings())).toEqual({})
  } finally {
    for (const cleanup of cleanups) {
      await cleanup()
    }
    await closeTestStores()
    setSecretStore(original)
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

it('detects a credential-only proxy change without exposing either credential', async () => {
  const read = async (password: string) => {
    const settings = {
      hostProxyMode: 'manual',
      httpProxyUrl: `http://secret-user:${password}@proxy.test:3128`
    } as const
    const snapshot = await hostProxySnapshot(settings)
    expect(describeHostProxy(settings)).toBe(snapshot.status)
    return snapshot
  }
  const before = await read('before-password')
  const after = await read('after-password')
  expect(before).toEqual(await read('before-password'))
  expect(before.status).toBe(after.status)
  expect(before.revision).not.toBe(after.revision)
  const malformed = {
    hostProxyMode: 'manual',
    httpProxyUrl: 'http://secret-user:bad-password@proxy.test:bad'
  } as const
  const failure = describeHostProxy(malformed)
  expect(failure).toContain('Error:')
  expect(JSON.stringify([before, after, failure, await hostProxySnapshot(malformed)])).not.toMatch(
    /secret-user|before-password|after-password|bad-password/
  )
})
