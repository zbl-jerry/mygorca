import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeEnvProfiles } from '../../claude-env-profiles'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-types'

export type ClaudeProfileSpawn = (command: string, env: Record<string, string>) => void

function refuse(): never {
  throw new Error('Managed Claude requires the default ~/.claude profile and system Claude CLI')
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

function readSettingsLayer(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null || value === false) {
    return {}
  }
  try {
    const parsed: unknown =
      typeof value === 'string'
        ? JSON.parse(value.startsWith('{') ? value : readFileSync(value, 'utf8'))
        : value
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid')
    }
    return parsed as Record<string, unknown>
  } catch {
    return refuse()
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
    Object.keys(launch.options.extraArgs ?? {}).some(
      (flag) => flag !== 'settings' && !allowed.has(flag)
    )
  ) {
    refuse()
  }
  const key = `chat:${sessionId}`
  const overlayPath = profiles.overlayPath(key)
  const configuredSettings = readSettingsLayer(launch.options.extraArgs?.settings)
  const directSettings = readSettingsLayer(launch.options.settings)
  const baseSettings = { ...configuredSettings, ...directSettings }
  // The SDK writes options.settings over extraArgs.settings; the overlay already carries that layer.
  const { settings: _direct, ...options } = launch.options
  launch.options = {
    ...options,
    extraArgs: { ...options.extraArgs, settings: overlayPath }
  }
  return (command, env) => {
    if (!command) {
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
    profiles.writeSettingsOverlay(`chat:${sessionId}`, target, baseSettings)
  }
}
