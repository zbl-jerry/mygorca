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
  if (!root) {
    throw new Error('Missing Mygorca data directory')
  }
  if (activeForwards.size) {
    throw new Error('Close active forwarded ports before updating')
  }
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(arg)) {
    throw new Error(`Invalid target update version: ${arg}`)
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
    if (!authorized()) {
      throw new Error('Desktop controller authorization lost')
    }
    if (terminals.length !== 0) {
      throw new Error(`Close ${terminals.length} active terminal(s) before updating`)
    }
    if (emulators !== false) {
      throw new Error('Stop running emulator sessions before updating')
    }
    if (activeForwards.size !== 0) {
      throw new Error('Close active forwarded ports before updating')
    }
    if ((getStructuredAgentSessionHost()?.chatSessionCount() ?? 0) !== 0) {
      throw new Error('Close active chat sessions before updating')
    }
    if (work.agentStates().some((agent) => agent.state === 'working')) {
      throw new Error('Wait for working agents to finish before updating')
    }
    if (work.automationsBusy() !== false) {
      throw new Error('Wait for running automations to finish before updating')
    }
    if (work.hasStagedMigration()) {
      throw new Error('Finish staged data migration before updating')
    }
    if (rpc.readClientActivity().requestsInFlight !== 0) {
      throw new Error('Wait for in-flight requests to finish before updating')
    }
    if (!saveTargets()) {
      throw new Error('Could not write update recovery targets')
    }
    if (!requestMygoUpdateShutdown()) {
      throw new Error('Local host shutdown handler is unavailable')
    }
    rpc.fenceForIdleStop()
    return true
  } finally {
    // A claimed shutdown already holds terminal and chat admission until exit.
    admission.release()
  }
}
