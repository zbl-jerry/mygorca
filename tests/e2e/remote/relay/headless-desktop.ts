import { checkHostIsolation } from './headless-multi-host'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { checkConcurrentForwards, checkForward } from './headless-port-forward'
import { createServer } from 'node:net'
import { openControl } from './headless-control'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { runProcess, spawnProcess } from '@orca/process-host'
import { chromium, expect } from '@playwright/test'
import type { ServeReadiness } from '../../../../src/main/server/serve-readiness'
import type {} from '../../../../src/preload/api-types'

export async function stopHost(host: ReturnType<typeof spawnProcess>) {
  if (host.exitCode !== null || host.signalCode !== null) {
    return
  }
  const exited = once(host, 'exit')
  host.kill('SIGTERM')
  const timer = setTimeout(() => host.kill('SIGKILL'), 10000)
  try {
    await exited
  } finally {
    clearTimeout(timer)
  }
}

export async function checkDesktop(
  remoteEnv: NodeJS.ProcessEnv,
  remoteServerPort: number,
  offer: { pairingUrl: string; deviceId: string },
  signIn: (env: NodeJS.ProcessEnv, home: string) => Promise<void>,
  newOffer: () => Promise<{ pairingUrl: string; deviceId: string }>,
  devices: () => Promise<string[]>,
  other: {
    home: string
    restartRelay: () => Promise<void>
    offline: () => Promise<void>
    restart: () => Promise<void>
    offer: { pairingUrl: string; deviceId: string }
    devices: () => Promise<string[]>
  }
) {
  assert(offer.pairingUrl && offer.deviceId)
  const browser = await chromium.launch({ headless: true })
  const root = mkdtempSync(resolve('.cache/desktop-'))
  const env = { ...remoteEnv, ORCA_USER_DATA: root, ORCA_USER_DATA_PATH: root, HOME: root }
  const socket = join(root, 's')
  const server = createServer()
  let host: ReturnType<typeof spawnProcess> | undefined
  try {
    server.listen(socket)
    await once(server, 'listening')
    const boot = async (port?: string) => {
      const token = () => randomBytes(22).toString('hex')
      const generation = token(),
        secret = token()
      const child = spawnProcess({
        program: resolve('out/mygorca-orcad/orcad'),
        args: [
          '--bind',
          '127.0.0.1',
          '--port',
          port ?? '0',
          ...(port ? ['--no-pairing'] : []),
          '--web-client-root',
          resolve('out/web'),
          '--json'
        ],
        cwd: root,
        env: { ...env, MYGORCA_CONTROL: '1' },
        timeoutMs: null
      })
      host = child
      child.stderr.resume()
      const signal = AbortSignal.timeout(60000)
      const stdout = createInterface({ input: child.stdout })
      const connected = Promise.all([
        once(server, 'connection', { signal }),
        once(stdout, 'line', { signal })
      ])
      child.stdin.end(JSON.stringify({ secret, generation, socket, recoveryKey: token() }))
      const [[control], [line]] = await connected
      const request = await openControl(control, secret, generation)
      const ready: ServeReadiness = JSON.parse(line)
      return { ready, request, child }
    }
    const initial = await boot()
    const { ready } = initial
    let request = initial.request
    assert(ready.pairing.available && ready.pairing.webClientUrl)
    assert.equal(ready.runtimeId, await request('host.ping'))
    await assert.rejects(request('cloud.settings'), /Rejected cloud.settings/)

    const updateVersion = '1.4.214.2'
    await assert.rejects(
      request('host.stopForUpdate', updateVersion),
      /Rejected host.stopForUpdate/
    )
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const url = new URL(ready.pairing.webClientUrl)
    assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port)
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort()
    )
    const reads = new Set([
      'account.status',
      'account.list',
      'cloud.settings',
      'relay.list',
      'relay.forwards'
    ])
    await page.exposeBinding('callMygo', ({ frame }, method: string, op: string, arg: string) => {
      assert(frame === page.mainFrame() && new URL(frame.url()).origin === url.origin)
      assert(method === 'Desktop.Invoke' && reads.has(op))
      return request(op, arg)
    })
    await page.addInitScript(() => {
      if ('callMygo' in window && typeof window.callMygo === 'function') {
        Object.assign(window, { mygo: { call: window.callMygo } })
      }
    })
    await page.goto(url.href)
    await page.waitForFunction(() => !!window.api?.runtime?.getStatus && !location.hash)
    const device = await page.evaluate(
      async () => (await window.api.runtime.getStatus()).pairedDeviceId
    )
    assert(device)
    await request('cloud.settings')
    await page.reload()
    await page.waitForFunction(() => !!window.api?.runtime?.getStatus)
    const status = await page.evaluate(() => window.api.runtime.getStatus())
    assert.equal(status.pairedDeviceId, device)
    await request('cloud.settings')
    console.log('Desktop pairing, reload and verified IPC passed')

    const denied = await page.evaluate(() =>
      window.api.runtime.call({ method: 'network.portForward', params: {} })
    )
    assert(!denied.ok && denied.error.code === 'forbidden')
    const settings = await page.evaluate(() =>
      window.api.runtime.call({
        method: 'settings.update',
        params: { hostProxyMode: 'disabled' }
      })
    )
    assert(!settings.ok)
    assert.equal(await request('settings.proxy', 'disabled'), 'disabled')
    assert.equal(await request('settings.proxy', 'system'), 'system')
    console.log('Web mutations denied and native proxy change accepted')
    await signIn(env, root)
    const unrelated = (await devices()).filter((id) => id !== offer.deviceId)
    assert(unrelated.length)
    const assertRevoked = async (deviceId: string) => {
      await expect
        .poll(async () => (await devices()).includes(deviceId), { timeout: 20000 })
        .toBe(false)
      const remaining = await devices()
      assert(unrelated.every((id) => remaining.includes(id)))
      await expect
        .poll(
          () =>
            readdirSync(join(root, 'profiles'), { recursive: true, encoding: 'utf8' }).some(
              (path) => /relay-[a-f0-9]{64}\.json$/.test(path)
            ),
          { timeout: 10000 }
        )
        .toBe(false)
    }
    const record = await request<{ id: string }>('relay.import', offer.pairingUrl)
    const listing = await page.evaluate(() => window.api.runtimeEnvironments.list())
    assert(listing.some((entry) => entry.id === record.id))
    const result = await page.evaluate(
      (selector) => window.api.runtimeEnvironments.connect({ selector, timeoutMs: 10000 }),
      record.id
    )
    assert(result.ok)
    assert.equal(result.result.pairedDeviceId, offer.deviceId)
    assert.notEqual(result.result.runtimeId, ready.runtimeId)
    const forwarded = await page.evaluate(async (id) => {
      const query = { method: 'status.get', executionHost: `runtime:${id}` } as const
      const reply = await window.api.runtime.call(query)
      if (!reply.ok) {
        throw new Error(`Remote status failed: ${reply.error.code}`)
      }
      const unknown = { ...query, executionHost: 'runtime:mygorca-unknown' } as const
      const refused = await window.api.runtime.call(unknown).then(
        () => false,
        () => true
      )
      return { runtime: reply._meta.runtimeId, refused }
    }, record.id)
    assert.equal(forwarded.runtime, result.result.runtimeId)
    assert(forwarded.refused)
    console.log('Web selected the remote runtime, unknown host refused')
    assert(remoteEnv.HOME)
    const secondary = await request<{ id: string }>('relay.import', other.offer.pairingUrl)
    const both = await page.evaluate(() => window.api.runtimeEnvironments.list())
    const paired = both.map((entry) => entry.id)
    assert(paired.includes(record.id) && paired.includes(secondary.id))
    const { checkFirst: checkRemaining, checkBoth } = await checkHostIsolation(
      page,
      { id: record.id, home: remoteEnv.HOME, runtimeId: forwarded.runtime },
      { id: secondary.id, home: other.home, deviceId: other.offer.deviceId },
      ready.runtimeId
    )
    await other.restartRelay()
    await expect(checkBoth).toPass({ timeout: 60000, intervals: [1000, 3000] })
    console.log('Relay process restart recovered the paired folder read without re-import')
    await checkConcurrentForwards(request, record.id, secondary.id, remoteServerPort, async () => {
      await assert.rejects(
        request('host.stopForUpdate', updateVersion),
        /Rejected host.stopForUpdate/
      )
      assert.equal(ready.runtimeId, await request('host.ping'))
      await other.offline()
      await request('relay.forget', secondary.id)
    })
    assert.deepEqual(
      (await request<{ id: string }[]>('relay.list')).map((host) => host.id),
      [record.id]
    )
    await checkRemaining()
    const [exit, stopped] = await Promise.all([
      once(initial.child, 'exit', { signal: AbortSignal.timeout(30000) }),
      request('host.stopForUpdate', updateVersion)
    ])
    assert.equal(stopped, true)
    assert.deepEqual(exit, [0, null])
    await page.goto('about:blank')
    console.log('Unpaired and forwarding hosts refused update, idle host stopped cleanly')
    const backup = await runProcess({
      program: resolve('out/mygorca-orcad/orcad'),
      args: ['--mygorca-update-snapshot', '1.4.214.1', updateVersion],
      cwd: root,
      env,
      input: 'ARM\nSWAP\nRELEASE\n',
      timeoutMs: 30000
    })
    assert.equal(backup.code, 0)
    assert.equal(backup.stdout, 'MYGORCA_SNAPSHOT_READY\nMYGORCA_SWAP_READY\nMYGORCA_RELEASED\n')
    await other.restart()
    assert((await other.devices()).includes(other.offer.deviceId))
    const restarted = await boot(url.port)
    assert(!restarted.ready.pairing.available)
    request = restarted.request
    await page.goto(url.origin + url.pathname)
    await page.waitForFunction(() => !!window.api?.runtime?.getStatus)
    assert.equal((await page.evaluate(() => window.api.runtime.getStatus())).pairedDeviceId, device)
    await assert.rejects(request('host.verifyUpdate', '0.0.0.0'), /Rejected host.verifyUpdate/)
    assert.equal(await request('host.verifyUpdate', updateVersion), true)
    const restored = await page.evaluate(() => window.api.runtimeEnvironments.list())
    assert(
      restored.some((item) => item.id === record.id) &&
        !restored.some((item) => item.id === secondary.id)
    )
    console.log('Restored original Web key and retained only the live binding after two restarts')
    await expect
      .poll(async () => (await other.devices()).includes(other.offer.deviceId), { timeout: 20000 })
      .toBe(false)
    await checkRemaining()
    console.log('Primary folder remained accessible after secondary revocation')
    await request('relay.forget', record.id)
    await assertRevoked(offer.deviceId)
    console.log('Forget revoked the remote credential and retained unrelated devices')
    const next = await newOffer()
    const live = await request<{ id: string }>('relay.import', next.pairingUrl)
    await checkForward(request, live.id, env, root)
    await assertRevoked(next.deviceId)
    await signIn(env, root)
    assert.deepEqual(await request('relay.list'), [])
    const disconnected = await newOffer()
    await request('relay.import', disconnected.pairingUrl)
    await page.close()
    await expect
      .poll(() =>
        request('cloud.settings').then(
          () => false,
          (error) => error.message === 'Rejected cloud.settings'
        )
      )
      .toBe(true)
    console.log('Desktop IPC revoked after Web disconnect')
    const logout = await runProcess({
      program: process.execPath,
      args: [resolve('out/cli/index.js'), 'auth', 'logout', '--json'],
      env,
      cwd: root,
      timeoutMs: 12000
    })
    assert.equal(logout.code, 0)
    await assertRevoked(disconnected.deviceId)
    console.log('Offline Web device cleanup and remote retirement acknowledged')
  } finally {
    server.close()
    await browser.close()
    if (host) {
      await stopHost(host)
    }
    rmSync(root, { force: true, recursive: true })
  }
}
