import type { Automation } from '../../../shared/automations/automation-definition'
import { ClaudeProfileRouteError } from '../../claude/claude-env-profile-validation'
import { hostClaudeProfiles } from '../../claude/claude-env-profiles'
import type { AutomationLaunchGate } from './automation-launch-gate'

export function guardClaudeProfile(
  automation: Automation,
  gate: AutomationLaunchGate,
  reuse?: { chat: string; local: boolean } | { terminalRun: string }
) {
  const profiles = automation.agentId === 'claude' ? hostClaudeProfiles() : undefined
  if (profiles) {
    gate.profileConflict = () => {
      try {
        const chat = reuse && 'chat' in reuse ? reuse : undefined
        const route = profiles.automationRoute(automation.id, chat?.chat)
        if (route && chat && !chat.local) {
          return 'Claude automation and chat belong to different hosts.'
        }
        if (route && reuse && 'terminalRun' in reuse) {
          profiles.checkTerminalRun(automation.id, reuse.terminalRun)
        }
      } catch (error) {
        // A temporarily unreadable catalog or unavailable credential store must not pause a schedule.
        return error instanceof ClaudeProfileRouteError ? error.message : undefined
      }
      return undefined
    }
  }
  return profiles
}
