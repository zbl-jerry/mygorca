import { hostClaudeProfiles } from '../../../claude/claude-env-profiles'
import { applyHostProxy } from '../../../network/execution-host-proxy'
import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type StructuredAgentLaunchEnvSettings = Pick<
  GlobalSettings,
  'agentDefaultEnv' | 'hostProxyMode' | 'httpProxyUrl' | 'httpProxyBypassRules'
>

/** The configured proxy minus every spelling of a variable an override sets; proxy readers prefer
 * the lowercase name, so a leftover alias would mask the user's own value on any platform. */
function configuredProxyEnvUnder(
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  overrides: readonly Readonly<Record<string, string>>[]
): Record<string, string> {
  const overridden = new Set(
    overrides.flatMap((env) => Object.keys(env).map((key) => key.toUpperCase()))
  )
  return Object.fromEntries(
    Object.entries(buildConfiguredProxyEnv(settings)).filter(
      ([key]) => !overridden.has(key.toUpperCase())
    )
  )
}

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
  const agentEnv = isTuiAgent(agent) ? resolveTuiAgentLaunchEnv(agent, settings) : {}
  const scopedAccountEnv = scopeHostAccountLaunchEnv(agent, accountEnv)
  if (process.env.ORCA_SELF_HOSTED === '1') {
    const env = overlayEnvironmentVariables(agentEnv, scopedAccountEnv, platform)
    // Managed Claude resolves the proxy with its sealed credentials immediately before spawn.
    if (agent !== 'claude' || !sessionId || !hostClaudeProfiles()?.resolve(sessionId)) {
      applyHostProxy(env, settings, [scopedAccountEnv, agentEnv])
    }
    return env
  }
  return overlayEnvironmentVariables(
    overlayEnvironmentVariables(
      configuredProxyEnvUnder(settings, [agentEnv, scopedAccountEnv]),
      agentEnv,
      platform
    ),
    scopedAccountEnv,
    platform
  )
}

/** The same overlay for a launch that has no account binding yet. */
export function structuredAgentSettingsEnv(
  agent: string,
  settings: Partial<StructuredAgentLaunchEnvSettings>,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  return structuredAgentLaunchEnv(agent, settings, {}, platform)
}
