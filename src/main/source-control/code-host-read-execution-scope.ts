import { snapshotGhEnv } from '../../shared/self-hosted/github-environment'
import { isSelfHostedBuild } from '../../shared/self-hosted/feature-policy'
import { createHash } from 'node:crypto'

export function codeHostReadExecutionScope<T extends object>(
  options: T & { env?: NodeJS.ProcessEnv; admissionTier?: unknown },
  environment: NodeJS.ProcessEnv = options.env ?? process.env
): string {
  const { admissionTier: _admissionTier, ...executionOptions } = options
  const selfHosted = isSelfHostedBuild()
  const env = selfHosted ? snapshotGhEnv(environment) : environment
  const scoped =
    selfHosted && options.env
      ? { ...executionOptions, env: options.env === environment ? env : snapshotGhEnv(options.env) }
      : executionOptions
  // gh wrappers and credential selection can depend on cwd and the inherited environment.
  return createHash('sha256')
    .update(
      JSON.stringify([
        scoped,
        process.cwd(),
        Object.entries(env).sort(([a], [b]) => a.localeCompare(b, 'en'))
      ])
    )
    .digest('hex')
}
