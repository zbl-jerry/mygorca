import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { assertTerminalStartAllowed } from '../../runtime/terminal/launch/terminal-start-ownership'

it('protects managed Claude fork sources independently of the new writer', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-fork-'))
  const source = '55550000-0000-4000-8000-000000000000'
  const dest = '11110000-0000-4000-8000-000000000000'
  const runtime = { ensureStructuredAgentSessionHost: async () => {} }
  try {
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    const dir = join(home, '.mygorca', 'claude-terminal-routes')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, createHash('sha256').update(source).digest('hex')), '{}')
    await expect(
      assertTerminalStartAllowed(runtime, `claude --resume ${source} --fork-session`)
    ).rejects.toThrow('profile-bound')
    await expect(
      assertTerminalStartAllowed(
        runtime,
        ['claude', `--session-id=${dest}`, '--fork-session', `--resume=${source}`],
        { launchAgent: 'claude', resumeProviderSession: { id: dest } }
      )
    ).rejects.toThrow('profile-bound')
    await assertTerminalStartAllowed(runtime, `claude --resume ${dest} --fork-session`)
  } finally {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
})
