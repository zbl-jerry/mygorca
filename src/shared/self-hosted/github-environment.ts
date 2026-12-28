import { isSelfHostedBuild } from './feature-policy'

export const GH_TOKEN_ENV_KEYS: readonly string[] = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN'
]

export function ghTokenUnsetPrefix(): string {
  return isSelfHostedBuild() ? `unset ${GH_TOKEN_ENV_KEYS.join(' ')} && ` : ''
}

export function snapshotGhEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!isSelfHostedBuild()) {
    return { ...env }
  }
  // Filter names before reading values, including case variants on Windows.
  const next: NodeJS.ProcessEnv = {}
  for (const key of Object.keys(env)) {
    if (GH_TOKEN_ENV_KEYS.includes(key.toUpperCase())) {
      continue
    }
    const value = env[key]
    next[key] =
      key.toUpperCase() === 'WSLENV'
        ? value
            ?.split(':')
            .filter((part) => !GH_TOKEN_ENV_KEYS.includes(part.split('/')[0].toUpperCase()))
            .join(':')
        : value
  }
  return next
}
