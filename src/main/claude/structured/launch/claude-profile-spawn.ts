import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ClaudeEnvProfiles } from '../../claude-env-profiles'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-types'

export type ClaudeProfileSpawn = (command: string, env: Record<string, string>) => void

function refuse(): never {
  throw new Error('Managed Claude requires the native ~/.local/bin/claude and no launch overrides')
}

export function managedClaudeExecutable(): string {
  const home = realpathSync(homedir())
  const installed = join(home, '.local', 'bin', 'claude')
  const binary = realpathSync(installed)
  if (
    (process.platform !== 'darwin' && process.platform !== 'linux') ||
    (binary !== installed &&
      dirname(binary) !== join(home, '.local', 'share', 'claude', 'versions'))
  ) {
    refuse()
  }
  const file = openSync(binary, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const info = fstatSync(file)
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o122) !== 0o100) {
      refuse()
    }
    const header = Buffer.alloc(4)
    readSync(file, header, 0, 4, 0)
    const formats =
      process.platform === 'darwin' ? ['cffaedfe', 'cafebabe', 'cafebabf'] : ['7f454c46']
    if (!formats.includes(header.toString('hex'))) {
      refuse()
    }
    return binary
  } finally {
    closeSync(file)
  }
}

export function validateManagedClaudeEnv(env: NodeJS.ProcessEnv): void {
  // MyGo sets this memory flag for its Bun host, not for Claude.
  if (env.BUN_OPTIONS === '--smol') {
    delete env.BUN_OPTIONS
  }
  const home = homedir()
  if (
    (env.HOME && env.HOME !== home) ||
    Object.keys(env).some(
      (key) =>
        /^(?:DYLD_|LD_|BUN_OPTIONS$|BUN_BE_BUN$|BUN_CONFIG_|NODE_OPTIONS$|NODE_PATH$|NODE_TLS_REJECT_UNAUTHORIZED$|BASH_ENV$|ENV$|CLAUDE_CODE_PLUGIN_DIRS$|CLAUDE_CODE_SHELL_PREFIX$)/.test(
          key
        ) && env[key]
    )
  ) {
    refuse()
  }
}

export function managedClaudeSpawn(
  launch: ClaudeStructuredLaunch,
  profiles: ClaudeEnvProfiles,
  sessionId: string,
  stamp: string
): ClaudeProfileSpawn {
  const home = homedir()
  const allowed = new Set([
    'replay-user-messages',
    'thinking-display',
    'dangerously-skip-permissions',
    'no-chrome'
  ])
  if (
    launch.configuredProgram ||
    launch.prefixArgs?.length ||
    launch.claudeConfigDir !== join(home, '.claude') ||
    Object.keys(launch.options.extraArgs ?? {}).some((flag) => !allowed.has(flag))
  ) {
    refuse()
  }
  const binary = managedClaudeExecutable()
  if (
    launch.pathToClaudeCodeExecutable !== 'claude' &&
    launch.pathToClaudeCodeExecutable !== join(home, '.local', 'bin', 'claude') &&
    launch.pathToClaudeCodeExecutable !== binary
  ) {
    refuse()
  }
  launch.pathToClaudeCodeExecutable = binary
  return (command, env) => {
    if (command !== binary || managedClaudeExecutable() !== binary) {
      refuse()
    }
    validateManagedClaudeEnv(env)
    profiles.checkLive(sessionId, stamp)
    const target = { ...env, HOME: home }
    if (profiles.resolve(sessionId, target, { overrides: launch.env }) !== stamp) {
      refuse()
    }
    for (const key of Object.keys(env)) {
      if (!Object.hasOwn(target, key)) {
        delete env[key]
      }
    }
    Object.assign(env, target)
  }
}
