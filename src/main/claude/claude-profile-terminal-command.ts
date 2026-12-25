import { homedir } from 'node:os'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { isBunCompiledExecutable } from '../../shared/runtime/bun-compiled-executable'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { hostClaudeProfiles } from './claude-env-profiles'

export function managedTerminalCommand(id: string, revision: number) {
  const profile = hostClaudeProfiles()
    ?.list()
    .find((p) => p.id === id)
  if (
    !profile?.configured ||
    !profile.enabled ||
    profile.routeRevision !== revision ||
    process.platform === 'win32' ||
    !isBunCompiledExecutable()
  ) {
    throw new Error('Claude profile changed or unavailable')
  }
  const argv = [
    '/usr/bin/env',
    'ORCA_SELF_HOSTED=1',
    `ORCA_USER_DATA=${getProfileUserDataPath()}`,
    `HOME=${homedir()}`,
    process.execPath,
    '--claude-profile-run',
    id,
    String(revision)
  ]
  if (argv.some((value) => /[\r\n\0]/.test(value))) {
    throw new Error('Invalid Claude launch')
  }
  return `exec ${argv.map(quotePosixShell).join(' ')}`
}
