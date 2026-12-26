import { prepareUpdateRecovery } from './mygo-update-recovery'
import { requestMygoUpdateShutdown } from './host-lifecycle/orcad-lifecycle'
import {
  closeOrcadTerminalAdmissionForRestart,
  untilAborted
} from './updates/orcad-terminal-restart-safety'
import { active as activeForwards } from './runtime-relay/forward-registry'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getLocalPtyProvider } from '../providers/pty/registry'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'

export type MygoWork = {
  hasStagedMigration: () => boolean
  automationsBusy: () => boolean
  agentStates: () => readonly { state: string }[]
  emulatorsBusy: () => Promise<boolean>
}

export async function stopForMygoUpdate(
  arg: string,
  root: string | undefined,
  rpc: OrcaRuntimeRpcServer,
  work: MygoWork,
  device: string,
  authorized: () => boolean
): Promise<boolean> {
  if (!root || activeForwards.size || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(arg)) {
    throw new Error('Cannot prepare this host for an update')
  }
  const signal = AbortSignal.timeout(15000)
  const admission = await closeOrcadTerminalAdmissionForRestart({
    userDataPath: root,
    targetVersion: arg,
    candidateDaemonProtocol: null,
    signal
  })
  try {
    const saveTargets = await prepareUpdateRecovery(root, arg, device)
    const [terminals, emulators] = await untilAborted(
      () => Promise.all([getLocalPtyProvider().listProcesses(), work.emulatorsBusy()]),
      signal
    )
    // No await between this inventory, claiming shutdown and closing RPC admission.
    if (
      !authorized() ||
      terminals.length !== 0 ||
      emulators !== false ||
      activeForwards.size !== 0 ||
      (getStructuredAgentSessionHost()?.chatSessionCount() ?? 0) !== 0 ||
      work.agentStates().some((agent) => agent.state === 'working') ||
      work.automationsBusy() !== false ||
      work.hasStagedMigration() ||
      rpc.readClientActivity().requestsInFlight !== 0 ||
      !saveTargets() ||
      !requestMygoUpdateShutdown()
    ) {
      throw new Error('Cannot stop this host for an update')
    }
    rpc.fenceForIdleStop()
    return true
  } finally {
    // A claimed shutdown already holds terminal and chat admission until exit.
    admission.release()
  }
}
