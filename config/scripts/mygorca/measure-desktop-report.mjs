import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { summarizeBenchmarkSamples } from '../performance/measurement/benchmark-sample-summary.mjs'
import { compareBenchmarkArtifacts } from '../performance/measurement/compare-benchmark-artifacts.mjs'

function stats(values) {
  if (!values.length) {
    return { samples: 0, median: null, p95: null }
  }
  const { samples, medianMs, p95Ms } = summarizeBenchmarkSamples(values.map((x) => x * 1000000))
  return { samples, median: medianMs / 1000000, p95: p95Ms / 1000000 }
}

function analyze(key, slots, dir) {
  const differences = [],
    noise = [],
    missing = []
  for (let i = 0; i < slots.length; i += 2) {
    const [first, second] = slots.slice(i, i + 2)
    const [a, b] = first.arm === 'electron' ? [first, second] : [second, first]
    const x = a.values[key],
      y = b.values[key]
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      missing.push(
        ...[first, second].filter((s) => !Number.isFinite(s.values[key])).map((s) => s.slot)
      )
      continue
    }
    if (first.arm === second.arm) {
      noise.push(Math.abs(y - x))
      continue
    }
    differences.push({
      pair: first.pair,
      electron: x,
      mygo: y,
      delta: y - x,
      ratio: x === 0 ? null : (y - x) / x
    })
  }
  const reasons = []
  if (missing.length) {
    reasons.push('missing-values')
  }
  if (noise.length < 4 || differences.length < 4) {
    reasons.push('insufficient-pairs')
  }
  if (slots.some((s) => s.errors.length)) {
    reasons.push('invalid-or-incomplete-attribution')
  }
  const delta = stats(differences.map((d) => d.delta))
  const jitter = stats(noise)
  if (
    differences.length &&
    [0, 1].some((order) => {
      const group = differences.filter((d) => d.pair % 2 === order)
      return !group.length || stats(group.map((d) => d.delta)).median * delta.median <= 0
    })
  ) {
    reasons.push('order-disagreement')
  }
  if (jitter.samples && Math.abs(delta.median) <= jitter.p95) {
    reasons.push('within-repeat-noise')
  }
  const electron = stats(differences.map((d) => d.electron)),
    mygo = stats(differences.map((d) => d.mygo))
  let comparison = null
  if (differences.length) {
    function artifact(label, summary) {
      const path = join(dir, `${label}.json`)
      const data = key.endsWith('Ms')
        ? { summaryMedianMs: { [key]: summary.median } }
        : { summary: { [key]: summary.median } }
      writeFileSync(path, JSON.stringify(data))
      return path
    }
    const { metrics } = compareBenchmarkArtifacts({
      baselinePath: artifact('electron', electron),
      candidatePath: artifact('mygo', mygo)
    })
    comparison = { absoluteDelta: metrics[0].absoluteDelta, percentDelta: metrics[0].percentDelta }
  }
  return {
    unit: key.endsWith('Ms')
      ? 'ms'
      : key.endsWith('Bytes')
        ? 'bytes'
        : key.endsWith('Percent')
          ? '%'
          : 'count',
    electron,
    mygo,
    comparison,
    delta,
    ratio: stats(differences.map((d) => d.ratio).filter(Number.isFinite)),
    jitter,
    differences,
    missing,
    reasons,
    conclusion: reasons.length ? '未能确认' : delta.median < 0 ? 'lower' : 'higher'
  }
}

export function report(plan, runs) {
  const { phase } = plan.config
  const observed = [
    'firstEchoMs',
    'pageLoadMs',
    'hostReadyMs',
    'firstRpcMs',
    'firstRpcCallMs',
    'outputEchoMs',
    'editMs',
    'inputEchoMs',
    'recoveryRpcMs',
    'recoveryTerminalMs',
    'recoveryFailures',
    'duplicateSubscriptions',
    'downloadBytes',
    'unpackedBytes',
    'installedBytes',
    'deltaBytes',
    'fallbackCount',
    'officialAttempts'
  ]
  const sampled =
    phase === 'load'
      ? ['loadPeakBytes', 'loadFootprintBytes', 'agentPeakBytes', 'agentFootprintBytes']
      : [
          'idleMedianBytes',
          'idleFootprintBytes',
          'idleCpuPercent',
          'agentMedianBytes',
          'agentFootprintBytes',
          'agentCpuPercent'
        ]
  const indexed = new Map()
  for (const run of runs) {
    assert.deepEqual(run.plan, plan)
    const id = run.slot.slot
    assert.deepEqual(run.slot, plan.slots[id])
    assert(!indexed.has(id), 'duplicate slot')
    indexed.set(id, run)
  }
  let end = 0
  const slots = plan.slots.map((slot) => {
    const run = indexed.get(slot.slot)
    if (!run) {
      return { ...slot, errors: ['missing-run'], values: {} }
    }
    assert(
      Date.parse(run.started) >= end && Date.parse(run.ended) >= Date.parse(run.started),
      'invalid run order'
    )
    end = Date.parse(run.ended)
    const errors = [...run.errors]
    assert(Array.isArray(run.unassigned))
    if (!run.attributed || run.unassigned.length) {
      errors.push('unassigned')
    }
    const required =
      slot.arm === 'electron'
        ? ['shell', 'renderer', 'gpu', 'daemon']
        : ['shell', 'webContent', 'gpu', 'orcad', 'daemon']
    if (
      run.frames.length !== 31 ||
      run.frames.some((f) => required.some((role) => !f.processes.some((p) => p.role === role)))
    ) {
      errors.push('incomplete-census')
    }
    const values = {}
    for (const key of [...sampled, ...observed]) {
      const value = sampled.includes(key) ? run.totals[key] : run.observations[key]
      if (value == null) {
        continue
      }
      assert(Number.isFinite(value) && value >= 0, key)
      values[key] = value
    }
    if (values.firstRpcCallMs !== undefined && values.firstRpcMs === undefined) {
      errors.push('missing-rpc-startup')
    } else if (values.firstRpcCallMs > values.firstRpcMs) {
      errors.push('rpc-duration-exceeds-startup')
    }
    return { ...slot, errors, values, unassigned: run.unassigned, notes: run.notes }
  })
  const dir = mkdtempSync(join(tmpdir(), 'desktop-report-'))
  try {
    const metrics = Object.fromEntries(
      [...sampled, ...observed].map((key) => [key, analyze(key, slots, dir)])
    )
    const attempts = slots.map((s) => s.values.officialAttempts)
    return {
      plan,
      slots,
      metrics,
      traffic: attempts.some((n) => n > 0)
        ? 'failed'
        : attempts.every((n) => n === 0)
          ? 'zero-observed'
          : '未能确认',
      allowedRegression: null
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
