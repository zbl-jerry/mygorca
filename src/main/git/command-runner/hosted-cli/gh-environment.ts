import { isSelfHostedBuild } from '../../../../shared/self-hosted/feature-policy'
import {
  GH_TOKEN_ENV_KEYS,
  ghTokenUnsetPrefix,
  snapshotGhEnv
} from '../../../../shared/self-hosted/github-environment'

export { GH_TOKEN_ENV_KEYS, ghTokenUnsetPrefix, snapshotGhEnv }

export function ghTokenUnsetArgs(): string[] {
  return isSelfHostedBuild() ? GH_TOKEN_ENV_KEYS.flatMap((key) => ['-u', key]) : []
}

export function nonInteractiveGhEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...env,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_SPINNER_DISABLED: '1',
    GH_PAGER: '',
    NO_COLOR: '1',
    CLICOLOR_FORCE: '0',
    GH_FORCE_TTY: '',
    GH_DEBUG: '',
    // Why: gh 2.91-2.92 detach `gh send-telemetry` without a console, so its tzutil child flashes a window on Windows.
    GH_TELEMETRY: env.GH_TELEMETRY ?? 'false'
  }
}
