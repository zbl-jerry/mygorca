# Desktop performance evidence (GAP-13)

## 2026-12-25 · Apple M4 Pro (`mymbp`) 16-slot foreground cold-idle AB/BA · 未能确认

Checkout HEAD `56d7cd9adc92dddc408757234d65be9f90dbe5c8`, Node `24.22.3`, dedicated arm64 Apple M4 Pro (`mymbp-m4pro`, 12 logical cores, 24 GiB RAM, Darwin `24.6.0` / macOS `15.8.3`). Both `Orca.app` (Electron `45.6.1`, zip SHA-256 `ea992ac79af99f7620ab91f28e34f5804473916785ce7e9a0612ac15fc2625f8`) and `Mygorca.app` (`1.4.214.32`, local self-signed, zip SHA-256 `0ba0a4b3ba0a9b9a5af94084e1162f770d96c6aabe41d6031083f44320a4dab7`) were built from the same commit and run in foreground cold-start mode (`variant: full`, `phase: idle`, `state: foreground`, `start: cold`, `route: direct`, `proxy: disabled`, isolated `HOME` and user-data per slot, 1 synthetic terminal echoing a ready token, 50 s settle + 15 s warmup + 30 s @ 1 s sampling). Full raw report: [desktop-performance-mymbp-full-idle.json](desktop-performance-mymbp-full-idle.json).

| Metric                           | Electron median (4 AB/BA pairs) |                                     MyGo median (4 AB/BA pairs) | Relative delta | Repeat P95 jitter | Gate verdict |
| -------------------------------- | ------------------------------: | --------------------------------------------------------------: | -------------: | ----------------: | ------------ |
| `downloadBytes` (ZIP)            |       261,014,117 B (248.9 MiB) |                                       108,200,927 B (103.2 MiB) |     **-58.5%** |               0 B | `未能确认`\* |
| `installedBytes` (`.app`)        |       670,408,704 B (639.4 MiB) |                                       317,902,848 B (303.2 MiB) |     **-52.6%** |               0 B | `未能确认`\* |
| `idleMedianBytes` (summed RSS)   |   1,121,722,368 B (1,069.8 MiB) |                                   1,370,669,056 B (1,307.2 MiB) |     **+22.2%** |          17.7 MiB | `未能确认`\* |
| `idleCpuPercent` (1 core = 100%) |           6.83% (2 clean pairs) | 0.50% (2 clean pairs; 0.50–1.00% across all 7 clean MyGo slots) |     **-92.7%** |             0.17% | `未能确认`\* |
| `hostReadyMs`                    |                        958.8 ms |                                                      1,767.6 ms |     **+84.3%** |          201.2 ms | `未能确认`\* |
| `firstRpcMs`                     |                      1,557.8 ms |                                                      2,322.3 ms |     **+49.1%** |          198.7 ms | `未能确认`\* |
| `firstEchoMs`                    |                      4,250.1 ms |                                                      4,787.0 ms |     **+12.6%** |          313.7 ms | `未能确认`\* |

\* **Why the gate remains `未能确认`**: 7 of 8 MyGo slots completed with `errors: []` (only calibration `slot 2` recorded `missing-root` when a transient extra system `WebKit.GPU` PID exited during sampling), while 5 of 8 Electron slots recorded `unstable-cpu-census` from short-lived background helper churn during the 30 s idle window. Under `measure-desktop-report.mjs`, any slot error adds `invalid-or-incomplete-attribution` across all metrics, and `idleCpuPercent` had only 2 complete clean cross-build pairs (below the 4-pair minimum). Per §10.3, `allowedRegression` remains `null`.

**Key engineering finding from process breakdown**: MyGo's shell (~91 MiB), WebKit processes (~462 MiB combined across `WebContent`, `GPU`, and `Networking`), and terminal daemon (~97 MiB) total ~650 MiB, while the Bun-compiled `orcad` process alone held ~615 MiB RSS (~283–296 MiB real `Physical footprint` plus ~206 MiB `MADV_FREE` clean pages and 57 MiB read-only `__BUN` mapping).

**Post-optimization spot check (`1.4.214.33` on `mymbp`, live terminal open)**: After passing `BUN_OPTIONS=--smol` from `mygo-desktop/host.go`, skipping built-in browser engine hooks in `orcad-runtime-attachments.ts` under `ORCA_SELF_HOSTED=1`, and running post-startup `Bun.gc(true)` trims, `orcad` dropped to **310.1 MiB RSS / 146.3 MiB `Physical footprint`** (135.2 MiB at t=41 s idle, peak 151.3 MiB), bringing the full MyGo process tree with an active terminal down to **~712 MiB RSS / ~334 MiB `Physical footprint`** (compared to Electron's ~1,070 MiB RSS / ~605–650 MiB `Physical footprint`). `measure-desktop.mjs` now also collects `idleFootprintBytes` / `loadFootprintBytes` via macOS `top -l 1 -stats pid,mem`. Follow-up work should run a fresh 4-pair AB/BA on the optimized build and add `matched`, `load`, `tray`, `reopen`, and `relay` scenarios.

## 2026-12-25 · Earlier local sampler smoke · 未能确认

Checkout HEAD `e421caa07dd0ae069b3a7e9ccff5a0c7c5902c7d`, working tree with local changes, Node 24.22.3. The [raw sampler smoke](desktop-performance-smoke.json) covers Node alone on an arm64 Apple M4, 10 logical cores, 24 GiB, Darwin 24.6.0. After 15 s warmup, 31 snapshots span 30.007 s. Median RSS was 62,390,272 bytes and CPU was 0.300% of one core. These numbers only check collection. The smoke labels its own PID `shell` and excludes its `ps` child.

**Zero real desktop pairs.** Neither app was launched. `mygo-desktop/main.go` returns immediately under `ORCA_BACKGROUND_LAUNCH=1`. No approved live MyGo shell, attributable WebKit processes or equivalent Electron run was available. Both feature configurations lack repeat noise, paired desktop measurements, interaction traces, traffic captures, matched downloads and upgrade evidence. No allowed regression or benefit has been established. `measure-host.mjs` measures a different process set.

## Signed headless host · separate baseline

On an isolated arm64 Mac with the signed bundle in `out/mygorca-macos`, save each run separately:

```sh
export ORCA_BACKGROUND_LAUNCH=1
evidence=$(mktemp -d) &&
  node --import tsx config/scripts/mygorca/measure-host.mjs > "$evidence/host-performance.json" &&
  jq -e '.scope == "signed-host-only" and .failure == null and
    (.trials | length == 3 and all(.phase == "complete" and .cleanup == "complete" and
      (.idle | length == 31) and (.warmEchoMs | length == 6) and
      ([.readyMs, .firstRpcCallMs, .firstRpcMs, .terminalReadyMs] | all(type == "number" and . >= 0)) and
      .readyMs + .firstRpcCallMs <= .firstRpcMs and .firstRpcMs <= .terminalReadyMs)) and
    .timings.firstRpcCallMs.samples == 3' "$evidence/host-performance.json"
```

Each launch uses a fresh profile, not a flushed OS cache. `readyMs` ends at receipt of the readiness line; `firstRpcMs` runs from the same pre-launch timestamp through the first validated `status.get` (same runtime, graph ready). `firstRpcCallMs` times only that RPC wrapper through validation, including client-side transport work, not just server execution. Subtracting `readyMs` from `firstRpcMs` also counts readiness parsing and client construction. Do not backfill older reports.

Keep the raw JSON, machine alias, OS, Node version, commit and power mode together. Check `hostSha256`, `build` and `cohort` against the signed artifact and inventory before comparing repeats. Three samples give a descriptive maximum for P95, not a release gate or desktop result.

## Isolated Mac procedure

Use a dedicated arm64 Mac and disposable synthetic profiles. The CLI only reads process tables and files. It never launches, activates or stops a desktop. Keep `ORCA_BACKGROUND_LAUNCH=1` and leave installed apps alone. A lab harness must supply already-running, policy-approved test builds and readiness events. Current MyGo needs an approved background-capable test target before this is possible. Isolation alone does not change the launch policy. Foreground results require separately authorized lab evidence. Never relabel a hidden window as foreground or tray.

```sh
export ORCA_BACKGROUND_LAUNCH=1
sampler=config/scripts/mygorca/measure-desktop.mjs
node "$sampler" smoke > smoke.json
node "$sampler" plan config.json > plan.json
node "$sampler" report plan.json > missing.json
```

Use one directory per scenario. Replace the example identifiers with the actual clean source commit, artifact digests, machine alias and immutable fixture descriptions. The lab must check these against build provenance and the host. The sampler checks hardware properties, plan equality, slot/build labels and ordering. It cannot authenticate operator input or distinguish two identical Macs.

```json
{
  "commit": "e421caa07dd0ae069b3a7e9ccff5a0c7c5902c7d",
  "machine": "lab-mac-01",
  "electron": "electron-artifact-digest",
  "mygo": "mygo-artifact-digest",
  "variant": "matched",
  "features": "shared-feature-manifest-digest",
  "workspace": "synthetic-snapshot-digest",
  "terminals": 2,
  "output": "script-digest-and-rate",
  "proxy": "disabled",
  "network": "isolated-loopback",
  "format": "zip",
  "phase": "idle",
  "state": "hidden",
  "start": "cold",
  "route": "direct",
  "pairs": 4
}
```

- Run `matched` with the same optional features disabled, then `full` with each release's defaults and both manifests recorded. Separate `idle` and `load`, `foreground` and `tray`, `cold` and `reopen`, `direct` and `relay`. Keep OS, power mode, viewport, target, terminal count, output, proxy and network fixed within each plan.
- Follow `plan.slots` in order. A is Electron and B is MyGo. For four pairs the calibration is AA BB AA BB followed by AB BA AB BA. Restore the fixture before each slot. Cold requires fresh processes. For reopen, prepare an equivalent resident instance before triggering reopen. Avoid overlapping runs. Keep failed slots and reasons.
- At readiness pipe one input per slot as shown below. Replace all example PIDs. Supply the shell first, then detached or nested roots in parent-first order, with user Agent roots last. Verify detached WebContent, GPU, networking helpers, orcad and terminal daemon ownership from lab process association records and daemon health. Never claim all system WebKit processes by name. Use `helper` for additional verified helpers. Descendants are deduplicated by PID. Explicit roots override inferred roles. Agent trees are counted separately. Set `attributed` true only after verifying complete coverage. List ambiguous PIDs in `unassigned` and record the reason in `notes`. Keep only sanitized identifiers and reason codes.

```json
{
  "slot": 0,
  "build": "electron-artifact-digest",
  "roots": [
    { "pid": 101, "role": "shell" },
    { "pid": 102, "role": "daemon" }
  ],
  "attributed": false,
  "unassigned": [],
  "observations": {},
  "notes": ["ownership-pending"]
}
```

```sh
node "$sampler" sample plan.json < input-00.json > run-00.json
# Repeat for every slot with its own input and output filename.
node "$sampler" report plan.json run-*.json > report.json
```

If blocked, supply `{"slot":0,"build":"electron-artifact-digest","failure":"ready-timeout"}`. Missing runs remain visible. Archive the plan, inputs, raw runs, report and sanitized supporting traces together. The report can be regenerated offline. Do not combine retries from different plans.

## Measurement definitions

`ps` supplies cumulative CPU seconds and RSS converted from KiB to bytes. Summed RSS can double-count shared pages. It is not physical footprint. Idle waits 15 s after invocation and samples every second through 30 s. CPU is 100 × summed CPU seconds gained / actual elapsed seconds. Load begins immediately and needs sustained output for the entire 30 s. Each PID and the simultaneous total use idle median or sampled load maximum. Short-lived processes and peaks between polls can be missed. Churn invalidates idle CPU. Missing roots, gaps over 1.5 s, incomplete roles or uncertain ownership prevent confirmation.

The following `observations` come from external lab instruments. Supply finite nonnegative numbers in the indicated units, omit unknowns and retain reasons in `notes`. Keep work that disturbs idle outside its window. Capture interaction measurements before starting the sampler.

| Fields                                                                              | Evidence to collect                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `firstEchoMs`, `pageLoadMs`, `hostReadyMs`, `firstRpcMs`                            | Use a common monotonic clock from process creation or resident reopen request. Record first expected synthetic terminal reply with local echo disabled, page load, host readiness and successful RPC separately.                                                                                                                           |
| `outputEchoMs`, `editMs`, `inputEchoMs`                                             | Time input to matching reply during continuous output, edit to rendered change, and fixed direct or Relay input to echo.                                                                                                                                                                                                                   |
| `recoveryRpcMs`, `recoveryTerminalMs`, `recoveryFailures`, `duplicateSubscriptions` | Interrupt the route, time from restored connectivity to first successful RPC and terminal recovery, count failures and duplicate subscriptions.                                                                                                                                                                                            |
| `downloadBytes`, `unpackedBytes`, `installedBytes`, `deltaBytes`, `fallbackCount`   | Measure the same archive format, extracted logical file bytes and allocated bytes on disposable staged copies. Use real old/new releases. Separate business-only and runtime updates. Keep version IDs and full fallback reasons.                                                                                                          |
| `officialAttempts`                                                                  | Count automatic official cloud and telemetry DNS or outbound attempts including blocked requests. Any positive count fails. Capture per-process first run, migrated profile, offline, wake, update, diagnostics and feedback traces. Separate self-hosted, FCM, external tools and user actions. Zero observed requires a coverage review. |

For desktop runs, supply `firstRpcCallMs` only if the lab timed the same validated `status.get` wrapper on both arms. Never substitute host samples. Missing durations remain unconfirmed; a duration without its cumulative `firstRpcMs` or longer than that total invalidates the slot.

Arm summaries use complete cross-build pairs. `comparison` compares arm medians with the repository comparator. `differences` always subtracts Electron from MyGo, even for BA. `ratio` uses the Electron denominator and excludes zero baselines, which retain absolute differences. The repository summary uses average-middle median and descriptive nearest-rank P95. Same-build absolute deltas are pooled for `jitter`.

The initial screening rule chosen here requires at least four calibration and four comparison pairs, complete slots and attribution, matching direction in AB and BA, and a median paired difference beyond repeat P95. Otherwise the metric reads `未能确认`. Direction is descriptive. It does not establish statistical significance or release acceptance. After independent stable repeats, version the raw artifact references, machine and OS, commit and build IDs, scenario, statistics, allowed regression per metric and its rationale. Keep `allowedRegression` null until that review. Retain the same inputs for scheduled and manual performance runs and record release blockers with the same-commit verification manifest.
