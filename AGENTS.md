# Mygorca Repository Rules

Mygorca is a lightweight, self-hosted distribution built on upstream Orca (`main` mirrors upstream; active Mygorca integration lives on `dev`). Follow the upstream engineering discipline below **and** the Mygorca self-hosted boundaries.

# Never steal focus

- Run tests and agent-launched apps with `ORCA_BACKGROUND_LAUNCH=1`. Never show, focus or activate windows on the user's desktop; use CDP screenshots of hidden renderers (note: `mygo-desktop/main.go` exits immediately under `ORCA_BACKGROUND_LAUNCH=1`; foreground MyGo GUI tests belong only on an explicitly authorized idle/isolated Mac).

# Checks

For end-to-end branch review and PR submission, use [review-and-submit](docs/agents-md-refs/review-and-submit/SKILL.md).

CI runs everything on every push, and this machine is shared with other agents. Local checks only catch what you'd be embarrassed to push.

- **Your own scripts count too.** Fuzzers, simulators, benchmarks and before/after comparisons use at most 2 workers and the smallest sample that answers the question. Never one worker per core.
- `/tmp` is RAM on many Linux machines. Put checkouts, builds, installs and captures in `~/.cache/<task>`, and delete them when you finish.
- Run them under `timeout`, not detached (`nohup`, `setsid`), and stop every app, emulator, container and server you started before you finish.
- In a comparison loop, close any database a case opened for itself in `finally` with `db.close()`. Even `:memory:` databases hold native memory, and test teardown runs after the whole loop.
- In `mobile/`, `pnpm android:check <AVD> -- <command>` runs a foreground command on a temporary headless emulator and closes it afterward. [Several checks can share one boot](mobile/README.md#run-checks-on-a-temporary-android-emulator).

- Run `pnpm check:changed` once, right before pushing. Never `--no-verify`. It queues behind other agents' runs, so give it time and don't wrap it in your own lock.
- While iterating, run only what you touched: `pnpm test <file> --maxWorkers=2`, `pnpm tc:node|tc:web|tc:cli`, `oxlint --threads=2`/`oxfmt --threads=2` on your files, and for Go shell edits `cd mygo-desktop && go test -count=1 ./... && go vet ./...`. Never run the full suite or tests for code you didn't change. That's CI's job ([details](.github/CONTRIBUTING.md#targeting-local-tests)).
- If a check fails, fix the cause before re-running. If it fails twice, stop and report.
- **Never run raw `tsc`** (`tsc`, `npx tsc`, `node_modules/.bin/tsc`, `pnpm exec tsc`). Use `pnpm tc:node|tc:web|tc:cli` (or `node config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs --project=...` when avoiding `pnpm`), which runs incremental `bun check`.
- **Never run raw `vitest`** (`npx vitest`, `node_modules/.bin/vitest`, `node node_modules/vitest/vitest.mjs`, `pnpm exec vitest`): it skips the shared transform cache and costs twice the CPU, so the config refuses it. Use `pnpm test <file>` (or `node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts <file>` when avoiding `pnpm`), which uses the pinned Bun and the transform cache.

# Architecture

[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) maps the processes, what each owns, and where new code goes.

## Review and delivery

- Have independent reviewers examine the same revision and report all in-scope findings together. Consolidate duplicates, fix the issues in one batch, then run one coordinated re-review of the fixes and affected paths.
- Reuse accepted results for unchanged behavior. Repeat only checks affected by a change, invalidated evidence, or an explicit user request. Record unrelated improvements separately.
- Wait for required source reviews to pass before building final release packages. Verify and deliver those same artifacts. If a new blocker appears, reopen only the affected scope and rebuild only artifacts whose inputs changed.

# Mygorca Self-Hosted Boundaries

1. **Low-conflict upstream sync & naming boundary**
   - Keep user-facing Mygorca branding isolated to `src/renderer/src/i18n/self-hosted-brand.ts`, `config/vite.web.config.ts`, `mygo-desktop/`, and `mobile/app.config.js`.
   - **Never globally rename internal identifiers**: preserve upstream directory names, filenames, internal process names (`orcad`, `orca-sidecar`, `orca-terminal-host`), `ORCA_*` environment variables, and internal RPC/Relay protocol fields.
   - Update [`docs/self-hosted/seams.md`](./docs/self-hosted/seams.md) whenever a change touches an upstream integration seam, security boundary, or self-hosted policy entry.
2. **Feature policy & zero official egress**
   - `ORCA_SELF_HOSTED=1` / `MYGORCA_SELF_HOSTED` and [`src/shared/self-hosted/feature-policy.ts`](./src/shared/self-hosted/feature-policy.ts) are the single source of truth for disabled capabilities (built-in browser, Computer Use, provider accounts/usage polling, local STT, telemetry/diagnostics upload, cloud skill/bot/artifact sharing, official `tool-oauth`, and official Push fallback).
   - Never fall back to `*.orca.dev` or `*.onorca.dev` when self-hosted settings are empty or invalid.
3. **Browser & GUI automation rules**
   - Do not invoke Orca's disabled built-in `browser-use`, `agent-browser`, or `orca-computer-use` tools.
   - On macOS, use `ego-browser` (Ego Lite) for web browsing, preview, and browser automation.
   - Use `cua-driver` for native desktop GUI automation (and Linux GUI/browser automation). Never automate Keychain prompts, macOS security settings, or `sudo` privilege escalation.
4. **MyGo desktop shell & `orcad` packaging**
   - Keep `mygo-desktop/` cgo-free (`purego` for macOS frameworks).
   - Control channel between MyGo and local `orcad` must stay on a user-private (`0700`/`0600`) Unix domain socket with explicit allowlisted ops and native confirmation — never expose arbitrary RPC or pass control secrets to child shells/agents.
   - When rebuilding `orcad-bun` locally offline, set `ORCAD_RUST_BIN_DIR="$PWD/out/mygorca-libs"` if cached macOS `libsqlite3` is present, and copy `orca-socket-owner` before running `stage.mjs --check` or `mygo-desktop/package.mjs`.
5. **Check history before changing a boundary**
   - Before troubleshooting, merging upstream, or changing self-hosted behavior, search the [postmortems](./docs/self-hosted/postmortems/README.md) and scoped Git history by symptom, path, or symbol. Check the current source against [seams.md](./docs/self-hosted/seams.md) and select the [relevant verification entry points](./docs/self-hosted/postmortems/README.md#验证入口). Record evidence or gaps, not assumed passes.
6. **CLI + skill first**
   - Reuse supported CLI commands. For new capabilities, prefer a `mygorca` subcommand and an on-demand skill guide over another built-in tool. Neither grants extra permissions: respect the selected host, user authorization, feature policy, and native confirmations. If blocked, report the gap rather than bypassing a guard or switching hosts.

# Repo Rules

- **Do not add tests by default, including for bug fixes.** Prove the change by running it (app via CDP screenshot, CLI, script).
  - Write one only if you can name the data loss, security hole, race, wire/parser break or cross-platform path bug it catches. Can't name it? Don't write it.
  - Add a case to the existing test that owns the behavior before creating a file. Call real code with minimal mocks, hardcode expectations, and make sure it fails if the fix is reverted.
  - To check a regression, replay the relevant case (`-t <name>`) on the actual pre-fix code under an external process timeout. A stuck promise loop can starve Vitest’s own timer.
  - Never create a `.test.tsx`. Never test UI, wiring/IPC glue, mock calls, copy, constants or timing. Critical user flows go in `tests/e2e/golden-journeys`.
  - Delete low-value tests you touch instead of updating them. Read the [checklist](./docs/agents-md-refs/test-antipatterns.md) before adding any test; [perf contracts](./docs/agents-md-refs/test-antipatterns.md#perf-contracts) go only in `*.performance.test.*`.

# React update loops

- Keep render pure, including memo factories. Derive values directly, update state in the owning event, and use `CollapsePresence` from `@/components/ui/collapse` to retain content while closing. A fresh object can defeat a conditional setter on every retry (#89180).
- Measure an independent container or hidden sizing row. If a layout choice affects its own inputs, bound the number of synchronous retries. Preserve snapshot identity for unchanged store data.
- `pnpm check:render-write-ratchet` rejects `if (value !== last) setLast(value)` in render when `value` is a new object each time. Compare an id or revision instead; don't move the loop into an effect.

# Renderer store

Use `useAppStoreKey`, `useAppStoreEntry` or `useAppStoreFields` from `@/store/use-app-store-keys` for reactive reads and `appStoreActions` for commands. See [store guidance](src/renderer/src/store/AGENTS.md) when editing a store reader or writer, including in components.

# Design System

All UI work — layout, color, typography, spacing, component selection, UX behavior — must follow [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md). Use the tokens defined in `src/renderer/src/assets/main.css` (the canonical source) and the shadcn primitives in `src/renderer/src/components/ui/`. Don't invent new color values, font sizes, or shadow tiers when a documented one already covers the role.

# Electron UI Validation

- Always run tests and agent-launched apps in the background with `ORCA_BACKGROUND_LAUNCH=1`.
- Never steal monitor focus or reveal test windows: no `show()`, `showInactive()`, `bringToFront()`, `app.focus()`, or OS activation. Use CDP screenshots of hidden renderers.
- Keep native-focus and visible-window tests paused on the user's desktop; run them on an isolated display or CI.
- Rebuild modified launch-policy code before running an app (stale build wrappers are not safe).
- Use the `$electron` skill and Playwright CDP for rendered UI checks. Do not use computer-use for Electron UI validation on the user's primary desktop.
- Rendered UI E2E checks need an explicit, reproducible viewport and state.
- Screenshot presentational components without Electron: `pnpm fixtures:shot <id>` ([fixtures](docs/agents-md-refs/component-fixtures.md)).
- Screenshots/GIFs: dev build with seeded data, fixtures or mockups only; never real data.

# Code Style

## Avoid Comments

- Only use when code does not describe
- BE CONCISE. 1 LINE if possible (why not how)

# First Class Citizens

Every change must consider these areas:

1. Cross-Platform Support (mac/linux/windows)
   - Guard platform-specific behavior at runtime; use platform-aware shortcuts, paths, and existing process wrappers. Before changing platform-specific code, processes, shells, shortcuts, paths, or native modules, read [`docs/agents-md-refs/cross-platform-support.md`](./docs/agents-md-refs/cross-platform-support.md).
2. Remote hosts
   - Features should work locally and on remote hosts (including over self-hosted Relay).
3. Mobile
4. Folder Workspaces
   - Don't assume every workspace is a git worktree.

# Footguns

## Git / GitHub

If changing code around `git`, `gh`, source-control, or review behavior read [`docs/agents-md-refs/git-workflow.md`](./docs/agents-md-refs/git-workflow.md).

In a shared clone, fetch just the ref you need with `git fetch --no-tags origin <ref>`. A fetch with `--depth` can cut off history and slow down pushes in every worktree. Use a separate clone for shallow history.

To find lines matching any of several literal names in one commit, search once with `git grep -nF -e parsePaneKey -e getWorkspaceSession HEAD -- src/main/`. For a longer list, `git grep -nF -f - HEAD -- src/main/` reads one name per line from stdin.

To list files whose contents match a pattern across local commits, try `git rev-list --max-count=6 HEAD | pnpm -s history:grep 'runtime-electron-ratchet' config/scripts`. It reads one full commit ID per line and prints one JSON result per commit, reusing matches in unchanged files.
