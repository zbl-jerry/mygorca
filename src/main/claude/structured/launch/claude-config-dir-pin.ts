import { isSelfHostedBuild } from '../../../../shared/self-hosted/feature-policy'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

// Strip inherited account pins so only the session record selects the Keychain identity.
export function withoutInheritedClaudeConfigDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const next: Record<string, string> = {}
  // Do not bill an ambient key the user may have declined in the TUI. Explicit launch env wins later.
  const selfHosted = isSelfHostedBuild()
  for (const key of Object.keys(env)) {
    const name = platform === 'win32' ? key.toUpperCase() : key
    if (name === 'CLAUDE_CONFIG_DIR' || (selfHosted && name === 'ANTHROPIC_API_KEY')) {
      continue
    }
    const value = env[key]
    if (value !== undefined) {
      next[key] = value
    }
  }
  return next
}

export function defaultClaudeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  return (
    readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', platform)?.trim() ||
    join(homedir(), '.claude')
  )
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

// Pin only nondefault homes: even an explicit default changes the CLI's Keychain identity.
// Preserve the trimmed path's spelling; normalization is only for comparison.
export function claudeConfigDirEnvPatch(
  accountHome: string,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}
): { CLAUDE_CONFIG_DIR?: string } {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const resolved = accountHome.trim()
  if (!resolved || samePath(resolved, defaultClaudeConfigDir(env, platform), platform)) {
    return {}
  }
  return { CLAUDE_CONFIG_DIR: resolved }
}

/** Pin `accountHome` onto `env`, replacing any differently cased alias on Windows. */
export function withClaudeConfigDirEnv(
  env: Readonly<Record<string, string>> | undefined,
  accountHome: string,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const { CLAUDE_CONFIG_DIR } = claudeConfigDirEnvPatch(accountHome, { env, platform })
  return CLAUDE_CONFIG_DIR
    ? overlayEnvironmentVariables(env ?? {}, { CLAUDE_CONFIG_DIR }, platform)
    : { ...env }
}
