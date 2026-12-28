import { isSelfHostedBuild } from '../../../../shared/self-hosted/feature-policy'
import { snapshotGhEnv } from '../../../../shared/self-hosted/github-environment'

/** Git for Windows may invoke GIT_ASK_YESNO for locked files; Orca's own git actions never launch that prompt. */
export function gitEnvWithoutYesNoPrompt(): { env?: NodeJS.ProcessEnv } {
  const inherited = Object.keys(process.env).filter((key) => key.toUpperCase() === 'GIT_ASK_YESNO')
  if (inherited.length === 0 && !isSelfHostedBuild()) {
    return {}
  }
  const env = snapshotGhEnv()
  for (const key of inherited) {
    delete env[key]
  }
  return { env }
}
