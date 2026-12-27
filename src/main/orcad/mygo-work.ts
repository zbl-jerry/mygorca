import { isLocalHookConnectionId } from '../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isAgentExecuting } from '../../shared/agent-status/lifecycle/agent-works-behind-question'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AGENT_AWAKE_STATUS_STALE_AFTER_MS } from '../power/agent-awake-status-lease'
import { isKeepAwakeBlockedByTeam } from '../power/keep-awake-team-policy'
import { getLocalPtyProvider } from '../providers/pty/registry'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'

export type MygoWork = {
  hasStagedMigration: () => boolean
  automationsBusy: () => boolean
  agentStates: (options?: { observedOnly?: boolean }) => readonly AgentStatusIpcPayload[]
  emulatorsBusy: () => Promise<boolean>
}

export async function readMygoActivity(work: MygoWork, rpc: OrcaRuntimeRpcServer) {
  const terminals = await getLocalPtyProvider().listProcesses()
  return {
    terminals: terminals.length,
    chats: getStructuredAgentSessionHost()?.chatSessionCount() ?? 0,
    automations: work.automationsBusy(),
    requestsInFlight: rpc.readClientActivity().requestsInFlight,
    agents: work.agentStates().filter((agent) => agent.state === 'working').length
  }
}

export function shouldKeepAwake(work: MygoWork, mode: string): boolean {
  if ((mode !== 'auto' && mode !== 'on') || isKeepAwakeBlockedByTeam()) {
    throw new Error('Keep awake unavailable')
  }
  const now = Date.now()
  return (
    mode === 'on' ||
    work
      .agentStates({ observedOnly: true })
      .some(
        (row) =>
          isLocalHookConnectionId(row.connectionId) &&
          !row.providerSessionOnly &&
          !row.restoredUnconfirmed &&
          !row.isReplay &&
          !row.paneSleep &&
          isAgentExecuting(row) &&
          (row.structuredHost === 'owned' ||
            now - (row.evidenceObservedAt ?? row.receivedAt) <= AGENT_AWAKE_STATUS_STALE_AFTER_MS)
      )
  )
}
