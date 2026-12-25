// ORCA_BACKGROUND_LAUNCH=1 node --import tsx tests/e2e/remote/relay/headless-proxy.ts
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  executionHostProxy,
  parseMacSystemProxy
} from '../../../../src/main/network/execution-host-proxy'

const host = 'mygorca-proxy.invalid'
const url = `https://${host}`
const servers: Server[] = []
const hits: string[] = []

async function listen(server: Server) {
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  return address.port
}

async function proxy(name: string) {
  const server = createServer((req, res) => {
    hits.push(`${name} ${req.method} ${req.url}`)
    res.writeHead(407).end()
  })
  server.on('connect', (req, socket) => {
    hits.push(`${name} CONNECT ${req.url}`)
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')
  })
  const port = await listen(server)
  return { port, url: `http://127.0.0.1:${port}` }
}

async function main() {
  const home = mkdtempSync(join(tmpdir(), 'mygorca-proxy-'))
  try {
    const empty = join(home, 'empty')
    writeFileSync(empty, '')
    const run = (program: string, args: string[], env: Record<string, string> = {}) =>
      runProcess({
        program,
        args,
        cwd: home,
        timeoutMs: 10000,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          XDG_CONFIG_HOME: home,
          ORCA_BACKGROUND_LAUNCH: '1',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: empty,
          GIT_TERMINAL_PROMPT: '0',
          GH_CONFIG_DIR: home,
          GH_NO_UPDATE_NOTIFIER: '1',
          GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
          GH_PROMPT_DISABLED: '1',
          GH_ENTERPRISE_TOKEN: 'fixture-only',
          npm_config_cache: join(home, 'cache'),
          npm_config_userconfig: empty,
          npm_config_globalconfig: join(home, 'global'),
          npm_config_update_notifier: 'false',
          npm_config_fetch_retries: '0',
          ...env
        }
      })
    const a = await proxy('A')
    const b = await proxy('B')
    const system = (http: number, https: number) =>
      executionHostProxy(null, [], {}, () =>
        parseMacSystemProxy(`<dictionary> {
      HTTPEnable : 1
      HTTPProxy : 127.0.0.1
      HTTPPort : ${http}
      HTTPSEnable : 1
      HTTPSProxy : 127.0.0.1
      HTTPSPort : ${https}
      SOCKSEnable : 1
    }`)
      )
    const first = system(a.port, b.port)
    const switched = system(b.port, a.port)
    assert.equal(first.http_proxy, a.url)
    assert.equal(first.https_proxy, b.url)
    const curl = ['-q', '-fsS', '--max-time', '4', '--resolve', `${host}:443:127.0.0.1`, url]
    const clients: Record<string, string[]> = {
      curl,
      git: ['-c', 'credential.helper=', 'ls-remote', `${url}/fixture.git`],
      npm: ['ping', `--registry=${url}/`],
      gh: ['api', '--hostname', host, '/meta']
    }
    function verify(source: string, expected: string[]) {
      assert.deepEqual(hits.sort(), expected.sort(), `${source} route mismatch`)
      console.log(new Date().toISOString(), source, hits.splice(0).join(', ') || 'direct')
    }
    for (const [program, args] of Object.entries(clients)) {
      const version = await run(program, ['--version']).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' && (program === 'gh' || program === 'npm')) {
          console.log(`SKIP ${program} unavailable`)
          return null
        }
        throw error
      })
      if (!version) {
        continue
      }
      assert.equal(version.code, 0)
      console.log(program, version.stdout.split('\n')[0])
      for (const [name, env] of [
        ['B', first],
        ['A', switched]
      ] as const) {
        const result = await run(program, args, env)
        assert(result.code !== null && result.code !== 0 && !result.timedOut)
        verify(`${program} system 407`, [`${name} CONNECT ${host}:443`])
      }
    }
    const manual = { httpProxyUrl: a.url, hostProxyMode: 'manual' as const }
    const profile = { ALL_PROXY: b.url, NO_PROXY: '*' }
    const override = executionHostProxy(
      manual,
      [{ https_proxy: a.url, HTTPS_PROXY: b.url }, profile],
      {}
    )
    const profileOnly = executionHostProxy(manual, [{ ALL_PROXY: b.url }], {})
    const results = await Promise.all([
      run('curl', curl, override),
      run('curl', ['-q', '-fsS', `${url}:8443`], profileOnly)
    ])
    assert(results.every((result) => result.code !== 0 && !result.timedOut))
    verify('parallel override and profile 407', [`A CONNECT ${host}:443`, `B CONNECT ${host}:8443`])
    let received = 0
    const port = await listen(
      createServer((_req, res) => {
        received++
        res.end('fixture')
      })
    )
    const args = ['-q', '-fsS', '--resolve', `${host}:${port}:127.0.0.1`, `http://${host}:${port}/`]
    const rejected = await run('curl', args, first)
    assert.equal(rejected.code, 22)
    assert.equal(received, 0)
    verify('HTTP 407', [`A GET http://${host}:${port}/`])
    const disabled = executionHostProxy({ hostProxyMode: 'disabled' }, [profile], first)
    assert.deepEqual(disabled, {})
    const bypass = executionHostProxy(manual, [{ NO_PROXY: host }], {})
    for (const [source, env] of [
      ['NO_PROXY', bypass],
      ['disabled', disabled]
    ] as const) {
      const direct = await run('curl', args, env)
      assert.equal(direct.code, 0)
      assert.equal(direct.stdout, 'fixture')
      verify(source, [])
    }
    assert.equal(received, 2)
    const fromRoot = createRequire(resolve('package.json'))
    const bun = fromRoot.resolve('bun/bin/bun.exe')
    const sessionFetch = fromRoot.resolve('./src/main/network/main-session-fetch.ts')
    const probe = await run(
      bun,
      [
        '-e',
        `import { mainSessionFetch } from ${JSON.stringify(sessionFetch)}
        const result = await mainSessionFetch('http://127.0.0.1:${port}/')
        console.log(await result.text())`
      ],
      { ORCA_SELF_HOSTED: '1', http_proxy: a.url, https_proxy: b.url }
    )
    assert.equal(probe.code, 0)
    assert.equal(probe.stdout.trim(), 'fixture')
    verify('Bun host loopback with inherited proxy', [])
    assert.equal(received, 3)
    console.log('PASS proxy A/B, target received only the three direct requests')
  } finally {
    for (const server of servers) {
      server.close()
      server.closeAllConnections()
    }
    rmSync(home, { recursive: true, force: true })
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
