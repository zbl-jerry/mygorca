import { GH_TOKEN_ENV_KEYS, snapshotGhEnv } from '../../self-hosted/github-environment'
import { isSelfHostedBuild } from '../../self-hosted/feature-policy'

export function expandWindowsEnvironmentVariables(
  value: string,
  env: Readonly<Record<string, string | undefined>>
): string {
  let keysByLowerName: Map<string, string> | undefined
  const lookup = (name: string): string | undefined => {
    if (isSelfHostedBuild() && GH_TOKEN_ENV_KEYS.includes(name.toUpperCase())) {
      return undefined
    }
    const exact = env[name]
    if (typeof exact === 'string') {
      return exact
    }
    if (!keysByLowerName) {
      keysByLowerName = new Map()
      for (const key of Object.keys(env)) {
        const lower = key.toLowerCase()
        if (
          !keysByLowerName.has(lower) &&
          (!isSelfHostedBuild() || !GH_TOKEN_ENV_KEYS.includes(key.toUpperCase())) &&
          typeof env[key] === 'string'
        ) {
          keysByLowerName.set(lower, key)
        }
      }
    }
    const key = keysByLowerName.get(name.toLowerCase())
    return key ? env[key] : undefined
  }

  // Why: like ExpandEnvironmentStringsW, an unmatched %name% stays literal and
  // its closing % may open the next variable, so a stray % (C:\my%20tools)
  // cannot swallow a following %USERPROFILE%.
  let expanded = ''
  let copiedUntil = 0
  let open = value.indexOf('%')
  while (open !== -1) {
    const close = value.indexOf('%', open + 1)
    if (close === -1) {
      break
    }
    const replacement = close > open + 1 ? lookup(value.slice(open + 1, close)) : undefined
    if (replacement === undefined) {
      open = close
      continue
    }
    expanded += value.slice(copiedUntil, open) + replacement
    copiedUntil = close + 1
    open = value.indexOf('%', copiedUntil)
  }
  return copiedUntil === 0 ? value : expanded + value.slice(copiedUntil)
}

export function expandWindowsPathEnvironmentVariables(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  const sourceEnv = snapshotGhEnv(env)
  for (const key of Object.keys(env)) {
    const value = sourceEnv[key]
    if (key.toLowerCase() !== 'path' || typeof value !== 'string') {
      continue
    }
    env[key] = expandWindowsEnvironmentVariables(value, sourceEnv)
  }
}
