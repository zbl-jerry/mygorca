import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { chromium, type Browser } from '@playwright/test'
import { stopHost } from './headless-desktop'
import type { ServeReadiness } from '../../../../src/main/server/serve-readiness'
// oxlint-disable-next-line import/no-empty-named-blocks -- brings in preload/api-types global Window.api augmentations
import type {} from '../../../../src/preload/api-types'

async function main() {
  assert(process.platform === 'darwin' && process.env.ORCA_BACKGROUND_LAUNCH === '1')
  mkdirSync(resolve('.cache'), { recursive: true })
  const root = mkdtempSync(resolve('.cache/egress-'))
  const counts = { localHTTP: 0, localWS: 0, externalHTTP: 0, externalWS: 0, hostProxy: 0 }
  const proxy = createServer((_request, response) => {
    counts.hostProxy++
    response.writeHead(403).end()
  }).on('connect', (_request, socket) => {
    counts.hostProxy++
    socket.destroy()
  })
  let host: ReturnType<typeof spawnProcess> | undefined
  let browser: Browser | undefined
  try {
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    const address = proxy.address()
    assert(address && typeof address !== 'string')
    const url = `http://127.0.0.1:${address.port}`
    const local = 'localhost,127.0.0.1,::1'
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      ORCA_USER_DATA: root,
      ORCA_USER_DATA_PATH: root,
      ORCA_SELF_HOSTED: '1',
      ORCA_BACKGROUND_LAUNCH: '1',
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      ALL_PROXY: url,
      NO_PROXY: local,
      http_proxy: url,
      https_proxy: url,
      all_proxy: url,
      no_proxy: local,
      NODE_USE_ENV_PROXY: '1'
    }
    const child = spawnProcess({
      program: '/usr/bin/sandbox-exec',
      args: [
        '-p',
        '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))',
        resolve('out/mygorca-orcad/orcad'),
        '--bind',
        '127.0.0.1',
        '--port',
        '0',
        '--web-client-root',
        resolve('out/web'),
        '--json'
      ],
      cwd: root,
      env,
      timeoutMs: null
    })
    host = child
    child.stderr.resume()
    child.stdin.end()
    const [line] = await once(createInterface({ input: child.stdout }), 'line', {
      signal: AbortSignal.timeout(30000)
    })
    const ready: ServeReadiness = JSON.parse(line)
    assert(ready.pairing.available && ready.pairing.webClientUrl)
    const target = new URL(ready.pairing.webClientUrl)
    assert(target.protocol === 'http:' && target.hostname === '127.0.0.1' && target.port)
    console.log('Isolated host ready')
    browser = await chromium.launch({
      headless: true,
      args: [
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disable-background-networking',
        `--log-net-log=${root}/netlog.json`,
        '--no-proxy-server'
      ]
    })
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block'
    })
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === target.origin) {
        counts.localHTTP++
        return route.continue()
      }
      counts.externalHTTP++
      return route.abort()
    })
    await context.routeWebSocket(
      (url) => url.origin !== `ws://${target.host}`,
      (socket) => {
        counts.externalWS++
        return socket.close()
      }
    )
    const page = await context.newPage()
    page.on('websocket', (socket) => {
      if (new URL(socket.url()).origin === `ws://${target.host}`) {
        counts.localWS++
      }
    })
    await page.goto(target.href)
    const device = async () => {
      await page.waitForFunction(() => !!window.api?.runtime?.getStatus && !location.hash)
      return page.evaluate(async () => (await window.api.runtime.getStatus()).pairedDeviceId)
    }
    const id = await device()
    assert(id)
    await page.reload()
    assert((await device()) === id)
    await page.evaluate(() => {
      for (const name of ['offline', 'online', 'mygorca-resumed']) {
        window.dispatchEvent(new Event(name))
      }
    })
    // ast-grep-ignore: test-no-real-time-wait -- A negative egress check must observe the 15s renderer probe and randomized 15–45s host timer across processes.
    await delay(50000)
    assert((await device()) === id)
    await browser.close()
    const net = JSON.parse(readFileSync(`${root}/netlog.json`, 'utf8'))
    const types = net.constants.logEventTypes
    assert(
      Number.isInteger(types.DNS_TRANSACTION) &&
        Number.isInteger(types.HOST_RESOLVER_MANAGER_REQUEST)
    )
    const externalLookups = net.events.filter(
      (event: { type: number; phase: number; params?: { host?: string } }) =>
        event.type === types.HOST_RESOLVER_MANAGER_REQUEST &&
        event.phase === 1 &&
        !/^(?:[a-z]+:\/\/)?127\.0\.0\.1(?::[0-9]+)?$/.test(event.params?.host ?? '')
    ).length
    assert.equal(externalLookups, 0)
    assert.equal(
      net.events.some((event: { type: number }) => event.type === types.DNS_TRANSACTION),
      false
    )
    console.log({
      externalOrUnknownLookups: externalLookups,
      dnsTransactions: net.events.filter(
        (event: { type: number }) => event.type === types.DNS_TRANSACTION
      ).length,
      resolverStarts: net.events.filter(
        (event: { type: number; phase: number }) =>
          event.type === types.HOST_RESOLVER_MANAGER_REQUEST && event.phase === 1
      ).length
    })
    await stopHost(child)
    assert(counts.localHTTP > 0 && counts.localWS >= 2)
    assert.equal(counts.externalHTTP + counts.externalWS + counts.hostProxy, 0)
    console.log('Pairing, reload, synthetic resume and 50s observation passed')
  } finally {
    await browser?.close()
    if (host) {
      await stopHost(host)
    }
    proxy.close()
    proxy.closeAllConnections()
    rmSync(root, { recursive: true, force: true })
    console.log(counts)
  }
}
main().catch((error) => {
  console.error(
    error.name,
    error.stack
      ?.split('\n')
      .filter((line: string) => line.includes('headless-egress.ts:'))
      .map((line: string) => line.split('headless-egress.ts:').pop())
  )
  process.exitCode = 1
})
