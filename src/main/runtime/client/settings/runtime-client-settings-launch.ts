import { isDeepStrictEqual } from 'node:util'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { YOLO_TUI_AGENT_ENV } from '../../../../shared/agent-launch/permissions/tui-agent-permissions'
import { composeAgentLaunchProfile } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { legacyLaunchTextUpdates } from '../../../../shared/agent-launch/choices/agent-launch-permission-updates'

type LaunchSource = Parameters<typeof legacyLaunchTextUpdates>[0]

export function clientLaunchProfile(settings: LaunchSource, platform: NodeJS.Platform) {
  const profile = composeAgentLaunchProfile(settings, platform)
  if (process.env.ORCA_SELF_HOSTED !== '1') {
    return profile
  }
  // Publish only exact permission presets. Empty entries prevent fallback to client bypass defaults.
  const agentDefaultEnv = Object.fromEntries(
    Object.entries(YOLO_TUI_AGENT_ENV).map(([agent, preset]) => {
      const stored = isTuiAgent(agent) ? profile.agentDefaultEnv[agent] : undefined
      return [
        agent,
        Object.entries(preset).every(([name, value]) => stored?.[name] === value)
          ? { ...preset }
          : {}
      ]
    })
  )
  return { ...profile, agentDefaultEnv }
}

export function clientLaunchTextUpdates(
  before: LaunchSource,
  updates: Parameters<typeof legacyLaunchTextUpdates>[1],
  platform: NodeJS.Platform
) {
  if (process.env.ORCA_SELF_HOSTED !== '1') {
    return legacyLaunchTextUpdates(before, updates, platform)
  }
  const { agentDefaultArgs, agentDefaultEnv } = updates
  // Ignore redacted echoes. Only named launch mutations may edit the host environment.
  if (
    agentDefaultEnv &&
    Object.keys(agentDefaultEnv).length > 0 &&
    !isDeepStrictEqual(agentDefaultEnv, clientLaunchProfile(before, platform).agentDefaultEnv)
  ) {
    throw new Error('Edit host environment variables individually with settings.mutateAgentLaunch')
  }
  return agentDefaultArgs === undefined
    ? {}
    : legacyLaunchTextUpdates(before, { agentDefaultArgs }, platform)
}
