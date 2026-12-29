import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { release } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcessSync, spawnProcess } from '@orca/process-host'
import { RuntimeClient } from '../../../src/cli/runtime/client.ts'
import {
  listLocalTerminalDaemonTargets,
  stopLocalTerminalDaemons
} from '../../../src/main/daemon/launch/local-terminal-daemon-stop.ts'
import { stopHost } from '../../../tests/e2e/remote/relay/headless-desktop.ts'
import {
  descendantsOf,
  readProcessRows
} from '../performance/idle-cpu/idle-cpu-process-sampling.mjs'
import { summarizeBenchmarkSamples } from '../performance/measurement/benchmark-sample-summary.mjs'

assert(process.platform === 'darwin' && process.arch === 'arm64')
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const app = realpathSync(resolve('out/mygorca-macos/Mygorca.app'))
const folder = join(app, 'Contents/Resources/orcad-runtime')
const host = join(folder, 'orcad')
const hashHost = () => createHash('sha256').update(readFileSync(host)).digest('hex')
const hostSha256 = hashHost()
const { GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = process.env
if (sha || run || attempt) {
  assert.match(sha, /^[a-f0-9]{40}$/)
  assert.match(run, /^\d+$/)
  assert.match(attempt, /^\d+$/)
}
const version = runProcessSync({
  program: '/usr/bin/plutil',
  args: ['-extract', 'CFBundleVersion', 'raw', join(app, 'Contents/Info.plist')]
}).stdout.trim()
assert.match(version, /^\d+(?:\.\d+){2,3}$/)
const build = readFileSync(join(folder, '.build-hash'), 'utf8').trim()
assert.equal(build, hostSha256.slice(0, 16))
assert.equal(
  runProcessSync({ program: '/usr/bin/codesign', args: ['--verify', '--deep', '--strict', app] })
    .code,
  0
)

class SampleError extends Error {}

function requireSample(condition, code) {
  if (!condition) {
    throw new SampleError(code)
  }
}

function failure(phase, error) {
  const reason = error instanceof SampleError ? error.message : 'operation-failed'
  return { phase, reason }
}

function launch(home) {
  const sandbox = `(version 1)(allow default)
    (deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))
    (deny file-read-data (subpath "/Users"))(allow file-read-data (subpath ${JSON.stringify(folder)}))
    (deny file-write* (subpath "/Users"))(deny mach-lookup (global-name "com.apple.securityd"))
    (deny process-exec (literal "/usr/bin/security") (literal "/usr/bin/open") (literal "/usr/bin/osascript"))`
  const child = spawnProcess({
    program: '/usr/bin/sandbox-exec',
    args: ['-p', sandbox, host, '--bind', '127.0.0.1', '--port', '0', '--no-pairing', '--json'],
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: home,
      TMPDIR: home,
      SHELL: '/bin/bash',
      ORCA_USER_DATA: home,
      ORCA_USER_DATA_PATH: home,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_SELF_HOSTED: '1',
      LC_ALL: 'C',
      TERM: 'xterm-256color'
    },
    cwd: home,
    timeoutMs: null
  })
  child.stdin.end()
  child.stderr.resume()
  return child
}

function roleOf(row, pid, daemon) {
  if (row.pid === pid) {
    return 'host'
  }
  if (row.pid === daemon) {
    return 'daemon'
  }
  if (row.command.includes('/bin/orca-terminal-host ')) {
    return 'pty'
  }
  return /^(?:-?bash|\/bin\/bash)\b/.test(row.command) ? 'shell' : 'helper'
}

function census(pid, daemon) {
  const start = performance.now()
  const rows = readProcessRows()
  const atMs = (start + performance.now()) / 2
  const tree = new Map()
  for (const root of [pid, daemon]) {
    for (const row of descendantsOf(rows, root)) {
      const { pid: id, cpuTimeSeconds, rssBytes } = row
      const role = roleOf(row, pid, daemon)
      tree.set(id, { pid: id, role, cpuTimeSeconds, rssBytes })
    }
  }
  requireSample(tree.has(pid) && tree.has(daemon), 'missing-process-root')
  return { atMs, processes: [...tree.values()].sort((a, b) => a.pid - b.pid) }
}

async function idle(trial, pid, daemon) {
  const warmup = performance.now()
  await delay(15000)
  const first = census(pid, daemon)
  trial.warmupMs = first.atMs - warmup
  trial.idle = [first]
  for (let second = 1; second <= 30; second++) {
    await delay(Math.max(0, first.atMs + second * 1000 - performance.now()))
    trial.idle.push(census(pid, daemon))
  }
  const last = trial.idle.at(-1)
  trial.elapsedMs = last.atMs - first.atMs
  requireSample(trial.elapsedMs >= 29000 && trial.elapsedMs <= 31000, 'invalid-idle-window')
  const totals = []
  let previous = first
  for (const point of trial.idle) {
    requireSample(point.processes.length === previous.processes.length, 'process-count-changed')
    if (point !== first) {
      const interval = point.atMs - previous.atMs
      requireSample(interval > 0 && interval < 2000, 'invalid-sample-interval')
    }
    let rss = 0
    for (const [i, row] of point.processes.entries()) {
      const prior = previous.processes[i]
      requireSample(row.pid === prior.pid && row.role === prior.role, 'process-changed')
      requireSample(
        Number.isFinite(row.cpuTimeSeconds) && row.cpuTimeSeconds >= prior.cpuTimeSeconds,
        'invalid-cpu-counter'
      )
      requireSample(Number.isSafeInteger(row.rssBytes) && row.rssBytes >= 0, 'invalid-rss')
      rss += row.rssBytes
    }
    totals.push(rss)
    previous = point
  }
  const cpuSeconds = last.processes.reduce(
    (sum, row, i) => sum + row.cpuTimeSeconds - first.processes[i].cpuTimeSeconds,
    0
  )
  trial.idleCpuPercent = (cpuSeconds * 100000) / trial.elapsedMs
  trial.idleMedianRssBytes = totals.sort((a, b) => a - b)[15]
}

async function sample(trial) {
  const home = mkdtempSync('/private/tmp/mygorca-bench-')
  const path = join(home, 'ws')
  let child, daemon, targets
  async function pinDaemon() {
    const listed = await listLocalTerminalDaemonTargets(home)
    requireSample(listed.length === 1 && JSON.parse(listed[0])[2] === daemon, 'daemon-mismatch')
    return listed
  }
  try {
    mkdirSync(path)
    const start = performance.now()
    child = launch(home)
    const [line] = await Promise.race([
      once(createInterface({ input: child.stdout }), 'line', {
        signal: AbortSignal.timeout(45000)
      }),
      once(child, 'exit').then(() => {
        throw new SampleError('early-host-exit')
      })
    ])
    trial.readyMs = performance.now() - start
    const ready = JSON.parse(line)
    requireSample(
      ready.runtimeId &&
        ready.health.buildHash === build &&
        ready.health.terminalDaemon.state === 'live',
      'invalid-host-readiness'
    )
    daemon = ready.health.terminalDaemon.pid
    requireSample(
      Number.isSafeInteger(daemon) && daemon > 1 && daemon !== child.pid,
      'invalid-daemon-pid'
    )
    const client = new RuntimeClient(home, 15000, null, null)
    async function rpc(method, params = {}) {
      trial.phase = method
      const reply = await client.call(method, params)
      requireSample(reply._meta.runtimeId === ready.runtimeId, 'runtime-changed')
      return reply.result
    }
    const rpcStart = performance.now()
    requireSample((await rpc('status.get')).graphStatus === 'ready', 'graph-not-ready')
    const rpcEnd = performance.now()
    trial.firstRpcMs = rpcEnd - start
    trial.firstRpcCallMs = rpcEnd - rpcStart
    const { repo } = await rpc('repo.add', { path, kind: 'folder' })
    const { worktrees } = await rpc('worktree.list', { repo: `id:${repo.id}` })
    const { terminal } = await rpc('terminal.create', {
      worktree: `id:${worktrees[0].id}`,
      presentation: 'background',
      command: `stty -echo; printf 'READY_%s\\n' ok; while IFS= read -r tag; do [ "$tag" = finish ] && break; printf 'ACK_%s\\n' "$tag"; done; exit`
    })
    async function waitFor(text) {
      const deadline = performance.now() + 10000
      while (performance.now() < deadline) {
        const screen = await rpc('terminal.read', { terminal: terminal.handle, limit: 80 })
        if (screen.terminal.tail.some((row) => row.trim() === text)) {
          return
        }
        await delay(10)
      }
      throw new SampleError('echo-timeout')
    }
    const send = (text) =>
      rpc('terminal.send', {
        terminal: terminal.handle,
        text,
        enter: true,
        interrupt: false,
        client: { type: 'desktop', id: 'orca-cli' }
      })
    async function echo() {
      const tag = randomBytes(10).toString('hex')
      const before = performance.now()
      await send(tag)
      await waitFor(`ACK_${tag}`)
      return performance.now() - before
    }
    await waitFor('READY_ok')
    trial.terminalReadyMs = performance.now() - start
    trial.coldEchoMs = await echo()
    trial.firstEchoMs = performance.now() - start
    trial.phase = 'pin-daemon'
    targets = await pinDaemon()
    trial.phase = 'idle'
    await idle(trial, child.pid, daemon)
    trial.warmEchoMs = []
    for (let i = 0; i < 6; i++) {
      trial.warmEchoMs.push(await echo())
    }
    await send('finish')
  } catch (error) {
    trial.failure = failure(trial.phase, error)
  }
  try {
    trial.cleanup = 'pin-daemon'
    try {
      if (!targets && daemon) {
        targets = await pinDaemon()
      }
    } finally {
      if (child) {
        trial.cleanup = 'stop-host'
        await stopHost(child)
      }
    }
    trial.cleanup = 'stop-daemon'
    await stopLocalTerminalDaemons(home, targets ?? [])
    trial.cleanup = 'remove-home'
    requireSample(realpathSync(home) === home, 'home-changed')
    rmSync(home, { recursive: true })
    trial.cleanup = 'complete'
  } catch (error) {
    trial.cleanupFailure = failure(trial.cleanup, error)
    throw error
  }
  if (trial.failure) {
    throw new SampleError(trial.failure.reason)
  }
  trial.phase = 'shutdown'
  requireSample(child.exitCode === 0, 'abnormal-host-exit')
  trial.phase = 'complete'
}

const trials = []
const report = {
  scope: 'signed-host-only',
  platform: process.platform,
  arch: process.arch,
  kernel: release(),
  build,
  hostSha256,
  cohort: { sha, run, attempt, version },
  trials
}
try {
  for (let i = 0; i < 3; i++) {
    const trial = { phase: 'launch', started: new Date().toISOString() }
    trials.push(trial)
    await sample(trial)
    console.error('Signed host trial', i + 1, 'first echo (ms)', trial.firstEchoMs.toFixed(1))
  }
  requireSample(hashHost() === hostSha256, 'host-changed')
  report.timings = Object.fromEntries(
    [
      'readyMs',
      'firstRpcMs',
      'firstRpcCallMs',
      'terminalReadyMs',
      'firstEchoMs',
      'coldEchoMs',
      'warmEchoMs'
    ].map((metric) => [metric, summarizeBenchmarkSamples(trials.flatMap((t) => t[metric]))])
  )
} catch (error) {
  const last = trials.at(-1)
  report.failure = last.failure ?? last.cleanupFailure ?? failure(last.phase, error)
  process.exitCode = 1
} finally {
  console.log(JSON.stringify(report, null, 2))
}
