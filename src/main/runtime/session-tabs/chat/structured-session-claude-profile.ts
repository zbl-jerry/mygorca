import { refuseManagedClaudeResume } from '../../../claude/claude-terminal-route'
import type { AgentSessionAttachParams } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import { chatCreationKey } from '../../../claude/claude-env-profile-validation'
import { hostClaudeProfiles } from '../../../claude/claude-env-profiles'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionCreateIntentInput } from '../../agent-session/ownership/structured-agent-session-create-adoption'

// An unsupported session permits a terminal fallback with the CLI's own credentials.
function profileRefusal() {
  return agentSessionRefusalError(
    'agent_session_operation_invalid',
    { reason: 'optionRejected' },
    'Claude profile unavailable. Check the profile on the execution host.'
  )
}

export function prepareClaudeChatBinding(
  input: StructuredAgentSessionCreateIntentInput,
  wslDistro: string | null
) {
  if (input.agent === 'claude' && input.resumeFrom) {
    const providerId = input.resumeFrom.providerSessionId
    const profiles = hostClaudeProfiles()
    try {
      if (input.claudeEnvProfileId !== undefined) {
        throw profileRefusal()
      }
      if (!profiles || wslDistro) {
        refuseManagedClaudeResume(providerId)
        return undefined
      }
      const stamp = profiles.terminals.route(providerId)
      if (!stamp) {
        return undefined
      }
      const { sessionId, clientOperationId } = input.envelope
      const createdBy = chatCreationKey(input.callerKey, clientOperationId, [
        input.worktree,
        providerId,
        stamp
      ])
      return async (created: boolean) => {
        try {
          if (created) {
            await profiles.terminals.adopt(providerId, sessionId, stamp, createdBy)
          }
          profiles.terminals.checkAdoption(providerId, sessionId)
        } catch {
          throw profileRefusal()
        }
      }
    } catch {
      throw profileRefusal()
    }
  }
  const profiles =
    input.agent === 'claude' && !input.resumeFrom && !input.forkFrom && !wslDistro
      ? hostClaudeProfiles()
      : undefined
  if (!profiles) {
    if (input.claudeEnvProfileId !== undefined) {
      throw profileRefusal()
    }
    return undefined
  }
  return async (created: boolean) => {
    const { sessionId } = input.envelope
    try {
      if (created) {
        const createdBy = chatCreationKey(input.callerKey, input.envelope.clientOperationId, [
          input.worktree,
          input.claudeEnvProfileId
        ])
        await profiles.bindNewChat(sessionId, input.claudeEnvProfileId, createdBy)
      } else {
        profiles.resolve(sessionId)
      }
    } catch {
      throw profileRefusal()
    }
  }
}

export function checkClaudeReservation(
  store: AgentSessionRecordStore,
  params: AgentSessionAttachParams
): boolean {
  const profiles = params.agent === 'claude' ? hostClaudeProfiles() : undefined
  if (!profiles) {
    return false
  }
  const { sessionId } = params.envelope
  const record = store.selectWritableRecord(sessionId)
  if (record.kind === 'unreadable') {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  const fresh = record.kind === 'missing'
  if (fresh && !params.prepareChatRoute && !params.fork) {
    // Resume and direct attach cannot claim a failed create's pending route.
    profiles.checkLive(sessionId, undefined)
  }
  return fresh
}

export async function prepareClaudeReservation(
  store: AgentSessionRecordStore,
  params: AgentSessionAttachParams
): Promise<void> {
  const fresh = checkClaudeReservation(store, params)
  await params.prepareChatRoute?.(fresh)
}
