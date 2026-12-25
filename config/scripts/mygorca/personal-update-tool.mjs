import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The builder and auditor share the updater's exact pinned internal archive format.
export function runUpdateTool(args, input) {
  const desktop = resolve(import.meta.dirname, '../../../mygo-desktop')
  const env = { ...process.env, GOWORK: 'off', GOPROXY: 'off', ORCA_BACKGROUND_LAUNCH: '1' }
  const moduleDir = execFileSync('go', ['list', '-m', '-f', '{{.Dir}}', 'github.com/egoist/mygo'], {
    cwd: desktop,
    env,
    encoding: 'utf8'
  }).trim()
  if (!moduleDir) {
    throw new Error('Missing pinned MyGo module')
  }
  const work = mkdtempSync(join(tmpdir(), 'mygorca-update-tool-'))
  try {
    for (const file of ['go.mod', 'go.sum', 'internal/update']) {
      cpSync(join(moduleDir, file), join(work, file), { recursive: true })
    }
    cpSync(join(import.meta.dirname, 'personal-feed.go'), join(work, 'personal-feed.go'))
    execFileSync('go', ['run', './personal-feed.go', ...args], {
      cwd: work,
      env,
      stdio: ['pipe', 'inherit', 'inherit'],
      input
    })
  } finally {
    execFileSync('/bin/chmod', ['-R', 'u+w', work])
    rmSync(work, { recursive: true, force: true })
  }
}
