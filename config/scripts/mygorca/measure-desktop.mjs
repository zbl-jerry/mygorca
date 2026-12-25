import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  classify,
  descendantsOf,
  readProcessRows
} from '../performance/idle-cpu/idle-cpu-process-sampling.mjs'
import { buildCounterbalancedSchedule } from '../performance/measurement/counterbalanced-benchmark-schedule.mjs'
import { summarizeBenchmarkSamples } from '../performance/measurement/benchmark-sample-summary.mjs'

const [command, file] = process.argv.slice(2)
assert.equal(process.env.ORCA_BACKGROUND_LAUNCH, '1')
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const print = (data) => console.log(JSON.stringify(data, null, 2))

function hardware() {
  assert(process.platform === 'darwin' && process.arch === 'arm64')
  const cpu = cpus()
  return {
    darwin: release(),
    arch: process.arch,
    model: cpu[0].model,
    cores: cpu.length,
    ramBytes: totalmem()
  }
}

function role(row) {
  if (/com\.apple\.WebKit\.WebContent/.test(row.command)) {
    return 'webContent'
  }
  if (/com\.apple\.WebKit\.GPU/.test(row.command)) {
    return 'gpu'
  }
  if (/(^|\/)orcad(\s|$)/.test(row.command)) {
    return 'orcad'
  }
  const type = classify(row, -1)
  return ['daemon', 'renderer', 'gpu'].includes(type) ? type : 'helper'
}

function census(roots) {
  const rows = readProcessRows().filter((row) => row.ppid !== process.pid)
  const tree = new Map()
  for (const { pid, role: kind } of roots) {
    for (const row of descendantsOf(rows, pid)) {
      const { pid: id, ppid, rssBytes, cpuTimeSeconds } = row
      tree.set(id, {
        pid: id,
        ppid,
        rssBytes,
        cpuTimeSeconds,
        role: id === pid || kind === 'agent' ? kind : role(row)
      })
    }
  }
  const processes = [...tree.values()].sort((a, b) => a.pid - b.pid)
  const sum = (agent) =>
    processes.reduce((n, p) => n + ((p.role === 'agent') === agent ? p.rssBytes : 0), 0)
  return {
    atMs: performance.now(),
    processes,
    rssBytes: sum(false),
    agentBytes: sum(true),
    missing: roots.filter((r) => !tree.has(r.pid))
  }
}

const FOOTPRINT_UNITS = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

function readPhysicalFootprints() {
  const map = new Map()
  try {
    const out = execFileSync('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024
    })
    let inTable = false
    for (const line of out.split('\n')) {
      if (!inTable) {
        if (/^\s*PID\s+MEM\s*$/.test(line)) {
          inTable = true
        }
        continue
      }
      const m = /^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line)
      if (!m) {
        continue
      }
      const bytes = Number.parseFloat(m[2]) * FOOTPRINT_UNITS[m[3]]
      if (Number.isFinite(bytes) && bytes >= 0) {
        map.set(Number.parseInt(m[1], 10), Math.round(bytes))
      }
    }
  } catch {}
  return map
}

async function sample(roots, load) {
  assert(roots[0]?.role === 'shell' && new Set(roots.map((r) => r.pid)).size === roots.length)
  for (const r of roots) {
    assert(Number.isSafeInteger(r.pid) && r.pid > 1)
    assert(
      ['shell', 'agent', 'orcad', 'daemon', 'webContent', 'gpu', 'helper', 'renderer'].includes(
        r.role
      )
    )
  }
  const start = performance.now()
  const frames = []
  const errors = new Set()
  for (let i = 0; i <= 30; i++) {
    await delay(Math.max(0, start + (load ? 0 : 15000) + 1000 * i - performance.now()))
    let frame
    try {
      frame = census(roots)
    } catch {
      errors.add('ps-failed')
      break
    }
    frame.atMs -= start
    frames.push(frame)
    if (frame.missing.length) {
      errors.add('missing-root')
      break
    }
    if (i && frame.atMs - frames[i - 1].atMs > 1500) {
      errors.add('sampling-gap')
    }
  }
  const first = frames[0],
    last = frames.at(-1)
  const elapsedMs = last?.atMs - first?.atMs
  const totals = {}
  const byPid = []
  if (frames.length === 31 && !errors.size) {
    const memory = (values) =>
      load ? Math.max(...values) : summarizeBenchmarkSamples(values).medianMs
    for (const pid of new Set(frames.flatMap((f) => f.processes.map((p) => p.pid)))) {
      const series = frames.map((f) => f.processes.find((p) => p.pid === pid)).filter(Boolean)
      const kind = series[0].role
      const row = {
        pid,
        role: kind,
        observations: series.length,
        rssBytes: memory(series.map((p) => p.rssBytes))
      }
      byPid.push(row)
      if (load) {
        continue
      }
      if (
        series.length !== frames.length ||
        series.some(
          (p, i) =>
            p.role !== kind ||
            !Number.isFinite(p.cpuTimeSeconds) ||
            (i && p.cpuTimeSeconds < series[i - 1].cpuTimeSeconds)
        )
      ) {
        errors.add('unstable-cpu-census')
        continue
      }
      row.cpuPercent =
        ((series.at(-1).cpuTimeSeconds - series[0].cpuTimeSeconds) * 100000) / elapsedMs
    }
    totals[load ? 'loadPeakBytes' : 'idleMedianBytes'] = memory(frames.map((f) => f.rssBytes))
    totals[load ? 'agentPeakBytes' : 'agentMedianBytes'] = memory(frames.map((f) => f.agentBytes))
    if (!load && !errors.size) {
      totals.idleCpuPercent = byPid.reduce((n, p) => n + (p.role === 'agent' ? 0 : p.cpuPercent), 0)
      totals.agentCpuPercent = byPid.reduce(
        (n, p) => n + (p.role === 'agent' ? p.cpuPercent : 0),
        0
      )
    }
    const footprints = readPhysicalFootprints()
    let nonAgentFp = 0
    let agentFp = 0
    let matchedFp = 0
    for (const row of byPid) {
      const fp = footprints.get(row.pid)
      if (fp != null) {
        row.footprintBytes = fp
        matchedFp += 1
        if (row.role === 'agent') {
          agentFp += fp
        } else {
          nonAgentFp += fp
        }
      }
    }
    if (matchedFp === byPid.length && matchedFp > 0) {
      totals[load ? 'loadFootprintBytes' : 'idleFootprintBytes'] = nonAgentFp
      totals.agentFootprintBytes = agentFp
    }
  }
  return { frames, elapsedMs, byPid, totals, errors: [...errors] }
}

function schedule(config) {
  const orders = buildCounterbalancedSchedule(config.pairs, 'electron', 'mygo')
  return [...orders.map(([arm]) => [arm, arm]), ...orders].flatMap((arms, pair) =>
    arms.map((arm, index) => ({ slot: pair * 2 + index, pair, arm, build: config[arm] }))
  )
}

if (command === 'smoke') {
  print({
    kind: 'node-only',
    hardware: hardware(),
    started: new Date(),
    ...(await sample([{ pid: process.pid, role: 'shell' }], false))
  })
} else if (command === 'plan') {
  const config = read(file)
  assert.match(config.commit, /^[a-f0-9]{40}$/)
  assert(['matched', 'full'].includes(config.variant))
  assert(['idle', 'load'].includes(config.phase))
  assert(['foreground', 'tray', 'hidden'].includes(config.state))
  assert(['cold', 'reopen'].includes(config.start))
  assert(['direct', 'relay'].includes(config.route))
  for (const key of [
    'machine',
    'workspace',
    'output',
    'proxy',
    'network',
    'electron',
    'mygo',
    'features',
    'format'
  ]) {
    assert(typeof config[key] === 'string' && config[key].trim(), key)
  }
  assert(
    Number.isSafeInteger(config.terminals) &&
      config.terminals > 0 &&
      config.electron !== config.mygo
  )
  print({ version: 1, hardware: hardware(), config, slots: schedule(config) })
} else if (command === 'sample') {
  const plan = read(file),
    input = read(0)
  assert.deepEqual(hardware(), plan.hardware)
  const slot = plan.slots[input.slot]
  assert.deepEqual(input.build, slot.build)
  assert.equal(input.slot, slot.slot)
  const started = new Date()
  const result = input.failure
    ? { errors: [input.failure], totals: {}, frames: [] }
    : await sample(input.roots, plan.config.phase === 'load')
  print({
    plan,
    slot,
    started,
    ended: new Date(),
    attributed: input.attributed === true,
    unassigned: input.unassigned ?? [],
    notes: input.notes,
    observations: input.failure ? {} : (input.observations ?? {}),
    ...result
  })
} else if (command === 'report') {
  const plan = read(file)
  assert.deepEqual(plan.slots, schedule(plan.config))
  const { report } = await import('./measure-desktop-report.mjs')
  print(report(plan, process.argv.slice(4).map(read)))
} else {
  throw new Error(
    'Use smoke | plan config.json | sample plan.json < input.json | report plan.json [runs...]'
  )
}
