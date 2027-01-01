import { checkDesktop, stopHost } from './headless-desktop'
import { checkSelfHostedHost } from './headless-control'
import { checkRuntimeLink } from './headless-runtime-link'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess, spawnProcess } from '@orca/process-host'
import { startCustomRelayStack } from './custom-relay-stack'

async function main() {
  const stack = await startCustomRelayStack()
  // orcad intentionally refuses to seal credentials under the OS temp directory.
  mkdirSync(resolve('.cache'), { recursive: true })
  const home = mkdtempSync(resolve('.cache/headless-'))
  const profile = join(home, 'profile')
  mkdirSync(profile, { mode: 0o700 })
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    ORCA_USER_DATA: profile,
    ORCA_USER_DATA_PATH: profile,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_CLOUD_CLIENT_ID: 'orca-desktop',
    ORCA_CLOUD_SERVER_CLIENT_ID: 'orca-server',
    ORCA_CLOUD_API_URL: stack.authUrl,
    ORCA_ARTIFACTS_API_URL: stack.authUrl,
    ORCA_RELAY_URL: stack.relayUrl,
    NODE_EXTRA_CA_CERTS: stack.certPath
  }
  const cli = resolve('out/mygorca-orcad/out/cli/index.js')
  const server = (env: NodeJS.ProcessEnv) =>
    spawnProcess({
      program: resolve('out/mygorca-orcad/orcad'),
      args: ['--bind', '127.0.0.1', '--port', '0', '--no-pairing', '--json'],
      env,
      cwd: env.HOME,
      timeoutMs: null
    })
  let host = server(env)
  const ready = async (host: ReturnType<typeof server>) => {
    let output = ''
    host.stdout.on('data', (b) => {
      output += String(b)
    })
    host.stderr.resume()
    // ast-grep-ignore: test-no-polling-loop -- waits for the child orcad process to print its readiness line
    for (let i = 0; i < 600; i++) {
      const line = output
        .split('\n')
        .slice(0, -1)
        .find((value) => value.includes('orca_server_ready'))
      if (line) {
        const endpoint = new URL(JSON.parse(line).boundEndpoint)
        assert.equal(endpoint.hostname, '127.0.0.1')
        assert(Number(endpoint.port) > 0)
        return Number(endpoint.port)
      }
      if (host.exitCode !== null || host.signalCode !== null) {
        break
      }
      // ast-grep-ignore: test-no-real-time-wait -- polls the child process output until readiness
      await delay(100)
    }
    throw new Error(`No orcad readiness (exit ${host.exitCode}, signal ${host.signalCode})`)
  }
  const command =
    (env: NodeJS.ProcessEnv) =>
    async (...args: string[]) => {
      const cmd = await runProcess({
        program: process.execPath,
        args: [cli, ...args, '--json'],
        env,
        cwd: env.HOME,
        timeoutMs: 60000
      })
      const response = JSON.parse(cmd.stdout || '{}')
      if (cmd.code !== 0) {
        throw new Error(
          `${args.join(' ')} failed: ${
            response.result?.relayFailure?.code ??
            response.result?.reason ??
            response.error?.code ??
            'unknown'
          }`
        )
      }
      return response.result
    }
  const invoke = command(env)
  const signIn = async (env: NodeJS.ProcessEnv, home: string) => {
    let prompt = ''
    const login = runProcess({
      program: process.execPath,
      args: [cli, 'auth', 'login', '--json'],
      env,
      cwd: home,
      timeoutMs: 45000,
      onStderr: (chunk) => {
        prompt += String(chunk)
      }
    })
    const finished = login.then(() => true)
    for (let i = 0; i < 200 && !prompt.includes('Waiting for you'); i++) {
      if (await Promise.race([finished, delay(100, false)])) {
        break
      }
    }
    const url = prompt.match(/https:\/\/\S+/)?.[0]
    const userCode = prompt.match(/code: +([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1]
    if (!url || !userCode) {
      throw new Error('No approval prompt')
    }
    assert.equal(new URL(url).origin, stack.authUrl)
    const browser = await chromium.launch({ headless: true })
    try {
      const page = await browser.newPage({
        ignoreHTTPSErrors: true,
        viewport: { width: 1280, height: 800 }
      })
      await page.route('**/*', (route) =>
        new URL(route.request().url()).origin === stack.authUrl ? route.continue() : route.abort()
      )
      assert.equal((await page.goto(url))?.status(), 200)
      assert((await page.locator('strong').innerText()) === userCode, 'Approval code mismatch')
      await page.getByLabel('Admin secret').fill(stack.secret)
      const [reply] = await Promise.all([
        page.waitForResponse((response) => response.request().method() === 'POST'),
        page.getByRole('button', { name: 'Approve sign-in' }).click()
      ])
      assert.equal(reply.status(), 200)
    } finally {
      await browser.close()
    }
    const result = await login
    if (result.code !== 0) {
      throw new Error('Login failed')
    }
  }
  try {
    await ready(host)
    await checkSelfHostedHost(profile)
    const skills = async (...args: string[]) => {
      const response = await runProcess({
        program: join(profile, 'cli', 'bin', 'mygorca'),
        args: ['skills', ...args],
        env,
        cwd: home,
        timeoutMs: 15000
      })
      assert.equal(response.code, 0, args.join(' '))
      return response.stdout
    }
    const listing: { topics: { name: string; description: string }[] } = JSON.parse(
      await skills('list', '--json')
    )
    const { topics } = listing
    const names = new Set(topics.map(({ name }) => name))
    assert(!names.has('orca-computer-use'))
    const external = ['orca-cli', 'orca-emulator', 'orca-emulator-android']
    for (const name of external) {
      assert(names.has(name), name)
    }
    for (const { name, description } of topics) {
      const guide = await skills('get', name, '--full')
      assert.doesNotMatch(
        `${description}\n${guide}`,
        /host-capability|built-in browser|orca-computer-use|agent-browser|browser-use|--browser-profile|\b(?:orca|mygorca) (?:computer|browser|bot tools|tab profile)\b/i,
        name
      )
      if (external.includes(name)) {
        assert(guide.includes('ego-browser') && guide.includes('cua-driver'), name)
      }
      if (name === 'orca-cli') {
        assert(guide.includes('mygorca skills get orca-cli --reference'))
        assert(guide.includes('$ORCA_TERMINAL_HANDLE'))
        assert(!/bundled-reference: references\/(?:skill-sharing|artifacts)\.md/.test(guide))
      }
    }
    console.log('Self-hosted CLI, manual updates and RPC policy passed')
    await signIn(env, home)
    assert.equal((await invoke('auth', 'status')).state, 'signed-in')
    console.log('approval and status passed')
    await stopHost(host)
    // The distributed host must enforce self-hosting even with a conflicting shell setting.
    host = server({ ...env, ORCA_SELF_HOSTED: '0' })
    const remoteServerPort = await ready(host)
    await checkSelfHostedHost(profile)
    assert.equal((await invoke('auth', 'status')).state, 'signed-in')
    console.log('restored session after orcad restart')
    let verifyRetirement: (() => Promise<void>) | undefined
    for (const scope of ['runtime', 'mobile']) {
      const offer = await invoke('pair', '--relay', ...(scope === 'mobile' ? ['--mobile'] : []))
      assert.equal(offer.available, true)
      assert.equal(offer.scope, scope)
      assert.equal(offer.endpoint, null)
      assert(offer.pairingUrl)
      if (scope === 'runtime') {
        verifyRetirement = await checkRuntimeLink(offer.pairingUrl, stack.relayUrl, stack.cert)
      }
      assert(stack.relayObservations.liveControls > 0)
      console.log(`${scope} Relay invitation passed`)
    }
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const otherHome = mkdtempSync(resolve('.cache/headless-'))
      const otherProfile = join(otherHome, 'profile')
      mkdirSync(otherProfile, { mode: 0o700 })
      const otherEnv = {
        ...env,
        HOME: otherHome,
        ORCA_USER_DATA: otherProfile,
        ORCA_USER_DATA_PATH: otherProfile
      }
      let other = server(otherEnv)
      try {
        await ready(other)
        await signIn(otherEnv, otherHome)
        const otherCommand = command(otherEnv)
        await checkDesktop(
          { ...env, ORCA_SELF_HOSTED: '1' },
          remoteServerPort,
          await invoke('pair', '--relay'),
          signIn,
          () => invoke('pair', '--relay'),
          async () =>
            (await invoke('pair', 'devices')).devices.map(
              (device: { deviceId: string }) => device.deviceId
            ),
          {
            home: otherHome,
            restartRelay: async () => {
              await stack.stopRelay()
              stack.startRelay()
              await expect
                .poll(() => stack.relayObservations.liveControls, { timeout: 60000 })
                .toBeGreaterThanOrEqual(2)
            },
            offline: () => stopHost(other),
            restart: async () => {
              other = server(otherEnv)
              await ready(other)
              assert.equal((await otherCommand('auth', 'status')).state, 'signed-in')
            },
            offer: await otherCommand('pair', '--relay'),
            devices: async () =>
              (await otherCommand('pair', 'devices')).devices.map(
                (device: { deviceId: string }) => device.deviceId
              )
          }
        )
      } finally {
        await stopHost(other)
        rmSync(otherHome, { recursive: true, force: true })
      }
    }
    assert(verifyRetirement)
    await verifyRetirement()
  } finally {
    await stopHost(host)
    await stack.close()
    rmSync(home, { recursive: true, force: true })
  }
}
main().catch((error) => {
  // Playwright errors can include approval URLs and pairing fragments.
  console.error(
    'Headless journey failed',
    error instanceof Error && /^Rejected [a-zA-Z.]+$/.test(error.message) ? error.message : '',
    error instanceof Error
      ? error.stack?.split('\n').filter((line) => line.includes('/tests/e2e/remote/relay/'))
      : ''
  )
  process.exitCode = 1
})
