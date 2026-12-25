import { createServer } from 'node:http'
import { fetchWithNodeEnvProxy } from './node-env-proxy-fetch'
import { listen, type Cleanups } from './node-env-proxy-fetch.test-fixture'
import { expect, it } from 'vitest'
import {
  applyHostProxy,
  executionHostProxy,
  executionHostRequestProxy,
  parseMacSystemProxy
} from './execution-host-proxy'
import { resolveEnvProxyForUrl } from '../../shared/network/websocket/env-proxy-websocket-agent'

const output = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.internal.test
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPProxy : 127.0.0.1
  HTTPPort : 8000
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : 9000
  SOCKSEnable : 1
}`

it('keeps independent CONNECT and plaintext proxy routes without proxying internal destinations', () => {
  const env = executionHostProxy(null, [], {}, () => parseMacSystemProxy(output))
  expect(env).toEqual({
    HTTP_PROXY: 'http://127.0.0.1:8000',
    http_proxy: 'http://127.0.0.1:8000',
    HTTPS_PROXY: 'http://127.0.0.1:9000',
    https_proxy: 'http://127.0.0.1:9000',
    NO_PROXY: 'localhost,127.0.0.1,::1,.internal.test,<local>',
    no_proxy: 'localhost,127.0.0.1,::1,.internal.test,<local>'
  })
  for (const host of ['[::1]', 'localhost', '127.0.0.1', 'printer', 'host.internal.test']) {
    expect(resolveEnvProxyForUrl(`wss://${host}`, env)).toBeNull()
  }
  expect(resolveEnvProxyForUrl('wss://remote.test', env)?.proxyUrl.port).toBe('9000')
})

it('uses the highest-priority layer per protocol and never widens a bypass across layers', () => {
  const host = { httpProxyUrl: 'http://host:80', httpProxyBypassRules: 'sensitive.test' }
  const inherited = { HTTP_PROXY: 'http://inherited', NO_PROXY: '*' }
  const env = executionHostProxy(
    host,
    [
      { https_proxy: 'http://override', HTTPS_PROXY: 'http://masked' },
      { HTTPS_PROXY: 'http://profile' }
    ],
    inherited
  )
  expect(env.http_proxy).toBe('http://host')
  expect(env.HTTPS_PROXY).toBe('http://override')
  expect(env.NO_PROXY).toBe('localhost,127.0.0.1,::1')
  expect(env.ALL_PROXY).toBeUndefined()
  const child = { ...env, ...inherited, PATH: '/bin' }
  applyHostProxy(child, { hostProxyMode: 'disabled' }, [child])
  expect(child).toEqual({ PATH: '/bin' })
})

it('keeps bypass rules on their own protocol for each request and redirect', () => {
  const route = executionHostRequestProxy(
    null,
    [],
    { HTTP_PROXY: 'http://inherited', NO_PROXY: 'plain.test' },
    () => ({ HTTPS_PROXY: 'http://system', NO_PROXY: 'secure.test' })
  )
  function proxyFor(url: string) {
    return resolveEnvProxyForUrl(url, route(new URL(url)))?.proxyUrl.hostname
  }
  for (const scheme of ['http', 'ws']) {
    expect(proxyFor(`${scheme}://plain.test`)).toBeUndefined()
    expect(proxyFor(`${scheme}://secure.test`)).toBe('inherited')
  }
  for (const scheme of ['https', 'wss']) {
    expect(proxyFor(`${scheme}://secure.test`)).toBeUndefined()
    expect(proxyFor(`${scheme}://plain.test`)).toBe('system')
  }
  expect(route().NO_PROXY).toBe('localhost,127.0.0.1,::1')
})

it('validates only the selected route for requests but both protocols for children', () => {
  const route = executionHostRequestProxy(
    null,
    [],
    { HTTP_PROXY: 'http://plain', NO_PROXY: 'a'.repeat(4090) },
    () => ({ HTTPS_PROXY: 'http://secure' })
  )
  for (const protocol of ['https', 'wss']) {
    const url = new URL(`${protocol}://remote.test`)
    expect(resolveEnvProxyForUrl(url, route(url))?.proxyUrl.hostname).toBe('secure')
  }
  for (const protocol of ['http', 'ws']) {
    expect(() => route(new URL(`${protocol}://remote.test`))).toThrow(
      'Proxy bypass rules are too long'
    )
  }
  expect(() => route()).toThrow('Proxy bypass rules are too long')
})

it('keeps an explicit secure route available when system lookup fails', () => {
  const route = executionHostRequestProxy(null, [], { HTTPS_PROXY: 'http://secure' }, () => {
    throw new Error('System lookup failed')
  })
  expect(route(new URL('https://remote.test')).HTTPS_PROXY).toBe('http://secure')
  expect(() => route(new URL('http://remote.test'))).toThrow('System lookup failed')
  expect(() => route()).toThrow('System lookup failed')
})

it('rejects a proxy URL that exceeds the limit after encoding credentials', () => {
  const ALL_PROXY = `http://${'汉'.repeat(240)}@proxy.test`
  expect(() => executionHostProxy(null, [], { ALL_PROXY })).toThrow('Invalid or unsupported proxy')
})

it('never truncates an exception into a wildcard when adding loopback rules', () => {
  const HTTP_PROXY = 'http://proxy.test'
  const prefix = Array.from({ length: 370 }, (_, i) => `h${String(i).padStart(4, '0')}.test,`).join(
    ''
  )
  for (const NO_PROXY of [`x${prefix}*.internal.test`, `${prefix}${prefix}`]) {
    expect(() => executionHostProxy(null, [], { HTTP_PROXY, NO_PROXY }, () => ({}))).toThrow(
      'Proxy bypass rules are too long'
    )
  }
})

it('ignores an unselected SOCKS fallback when both protocol routes are explicit', () => {
  const env = executionHostProxy(null, [], {
    http_proxy: 'http://proxy:8080',
    https_proxy: 'http://proxy:8080',
    ALL_PROXY: 'socks5://other:1080'
  })
  expect(env.HTTP_PROXY).toBe('http://proxy:8080')
  expect(env.HTTPS_PROXY).toBe('http://proxy:8080')
  expect(env.ALL_PROXY).toBeUndefined()
})

it('stops bypass lookup at the layer that requires the proxy', () => {
  const required = { ALL_PROXY: 'http://required' }
  const bypass = { NO_PROXY: '*' }
  const target = 'wss://remote.test'
  expect(
    resolveEnvProxyForUrl(target, executionHostProxy(null, [required, bypass], {}))?.proxyUrl
      .hostname
  ).toBe('required')
  const explicit = executionHostProxy(null, [bypass, required], {})
  expect(explicit.no_proxy).toBe('*')
  expect(resolveEnvProxyForUrl(target, explicit)).toBeNull()
  const cleared = executionHostProxy(null, [{ no_proxy: '' }, { ...required, ...bypass }], {})
  expect(resolveEnvProxyForUrl(target, cleared)?.proxyUrl.hostname).toBe('required')
})

it('refuses invalid, dynamic and unsupported routes without echoing credentials', () => {
  for (const value of [
    'ProxyAutoConfigEnable : 1',
    'SOCKSEnable : 1',
    'HTTPEnable : 1',
    'HTTPEnable : unknown',
    'HTTPEnable : 1\n HTTPProxy : user:secret@host\n HTTPPort : 80'
  ]) {
    expect(() => parseMacSystemProxy(`<dictionary> {\n${value}\n}`)).toThrow(
      /^(?!.*secret).*(unsupported|Invalid)/
    )
  }
  expect(() => executionHostProxy({ hostProxyMode: 'manual' }, [], {})).toThrow('Manual')
  expect(() =>
    executionHostProxy(null, [], { ALL_PROXY: 'socks5://user:secret@host:1080' })
  ).toThrow('Invalid or unsupported proxy. Configure an HTTP or HTTPS proxy.')
})

it.each([
  ['HTTPS', 'https', 'wss', 'ws', '8000'],
  ['HTTP', 'http', 'ws', 'wss', '9000']
])(
  'blocks only uncovered %s routes with a mixed macOS SOCKS fallback',
  (scheme, http, ws, covered, port) => {
    const system = () =>
      parseMacSystemProxy(output.replace(`${scheme}Enable : 1`, `${scheme}Enable : 0`))
    const route = executionHostRequestProxy(null, [], {}, system)
    expect(() => executionHostProxy(null, [], {}, system)).toThrow(/SOCKS fallback/)
    for (const protocol of [http, ws]) {
      expect(() => route(new URL(`${protocol}://remote.test`))).toThrow(/SOCKS fallback/)
      const bypass = new URL(`${protocol}://host.internal.test`)
      expect(resolveEnvProxyForUrl(bypass, route(bypass))).toBeNull()
    }
    const target = new URL(`${covered}://remote.test`)
    expect(resolveEnvProxyForUrl(target, route(target))?.proxyUrl.port).toBe(port)
    const key = `${scheme}_PROXY`
    const child = executionHostProxy(null, [], { [key]: 'http://inherited' }, system)
    expect(child[key]).toBe('http://inherited')
    expect(Reflect.ownKeys(child).sort()).toEqual([
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'no_proxy'
    ])
  }
)

it('checks SOCKS fallback again after a bypassed first hop redirects', async () => {
  const cleanups: Cleanups = []
  const server = createServer((_, response) => {
    response.writeHead(302, { location: 'https://remote.invalid' }).end()
  })
  const port = await listen(server, cleanups)
  try {
    const route = executionHostRequestProxy(null, [], {}, () =>
      parseMacSystemProxy(output.replace('HTTPSEnable : 1', 'HTTPSEnable : 0'))
    )
    await expect(fetchWithNodeEnvProxy(`http://127.0.0.1:${port}`, {}, route)).rejects.toThrow(
      /SOCKS fallback/
    )
  } finally {
    for (const cleanup of cleanups) {
      await cleanup()
    }
  }
})
