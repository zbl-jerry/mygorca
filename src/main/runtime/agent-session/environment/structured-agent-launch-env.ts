import { hostClaudeProfiles } from '../../../claude/claude-env-profiles'
import { applyHostProxy } from '../../../network/execution-host-proxy'
import { withoutFullAccessEnv } from '../../../../shared/agent-launch/permissions/agent-full-access-args'
import { buildLaunchProxyEnv } from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'hostProxyMode' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

/** Keep pushed CODEX_HOME only on Codex's own overlay; other chats get it at spawn composition. */
export function scopeHostAccountLaunchEnv(
  agent: string,
  accountEnv: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  if (agent === 'codex' || !Object.hasOwn(accountEnv, 'CODEX_HOME')) {
    return accountEnv
  }
  const { CODEX_HOME: _omitted, ...scoped } = accountEnv
  return scoped
}

// Local Claude home discovery precedes profile binding. Only the eventual launch needs a proxy.
export function accountHomeSettings(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>
): Partial<StructuredAgentLaunchEnvSettings> {
  return agent === 'claude' && process.env.ORCA_SELF_HOSTED === '1'
    ? { ...settings, hostProxyMode: 'disabled' }
    : settings
}

/** The settings overlay with the host's account overlay for `agent` on top: the configured proxy, as
 * terminals get it, under the agent's own env and account. */
export function structuredAgentLaunchEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  accountEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
  sessionId?: string
): Record<string, string> {
  const agentEnv = isTuiAgent(agent)
    ? expandHomeEnv(
        withoutFullAccessEnv(agent, resolveTuiAgentLaunchEnv(agent, settings), platform)
      )
    : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  if (process.env.ORCA_SELF_HOSTED === '1') {
    const env = overlayEnvironmentVariables(agentEnv, scopedAccountEnv, platform)
    // Profile launches apply the host proxy immediately before spawn.
    if (agent !== 'claude' || !sessionId || !hostClaudeProfiles()?.hasBinding(sessionId)) {
      applyHostProxy(env, settings, [scopedAccountEnv, agentEnv])
    }
    return env
  }
  const explicit = overlayEnvironmentVariables(
    overlayEnvironmentVariables({}, agentEnv, platform),
    scopedAccountEnv,
    platform
  )
  return { ...buildLaunchProxyEnv(settings, explicit, platform), ...explicit }
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}
