import type { MygoWork } from './mygo-work'
import { prepareUpdateRecovery } from './mygo-update-recovery'
import { hasMygoUpdateShutdown, requestMygoUpdateShutdown } from './host-lifecycle/orcad-lifecycle'
import { getOrcadStopTerminalAdmission } from './host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { untilAborted } from './updates/orcad-terminal-restart-safety'
import { active, pending } from './runtime-relay/forward-registry'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { hasRunningNotebookKernels } from '../notebook/running-notebook-kernels'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getLocalPtyProvider } from '../providers/pty/registry'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'

export async function stopForMygoUpdate(
  arg: string,
  root: string | undefined,
  rpc: OrcaRuntimeRpcServer,
  work: MygoWork,
  device: string,
  authorized: () => boolean,
  replyFlushed: Promise<void>
): Promise<boolean> {
  if (!root) {
    throw new Error('Missing Mygorca data directory')
  }
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(arg)) {
    throw new Error(`Invalid target update version: ${arg}`)
  }
  const admission = getOrcadStopTerminalAdmission()
  if (!admission || !hasMygoUpdateShutdown()) {
    throw new Error('Local host shutdown handler is unavailable')
  }
  const signal = AbortSignal.timeout(15_000)
  const assertReady = () => {
    signal.throwIfAborted()
    if (!authorized() || isHostShuttingDown()) {
      throw new Error('Desktop controller authorization lost')
    }
    if (work.hasStagedMigration()) {
      throw new Error('Finish staged data migration before updating')
    }
    if (active.size || pending.size) {
      throw new Error('Close active forwarded ports before updating')
    }
    if (hasRunningNotebookKernels()) {
      throw new Error('Shut down notebook kernels before updating')
    }
    if (
      getStructuredAgentSessionHost()?.chatSessionCount() ||
      work.agentStates().some((agent) => agent.state === 'working')
    ) {
      throw new Error('Close active chats and wait for working agents before updating')
    }
    if (work.automationsBusy() !== false || rpc.readClientActivity().requestsInFlight !== 0) {
      throw new Error('Pause automations and wait for pending requests before updating')
    }
  }
  assertReady()
  const saveTargets = await untilAborted(() => prepareUpdateRecovery(root, arg, device), signal)
  const provider = getLocalPtyProvider()
  const inspect = async () => {
    const [terminals, emulators] = await untilAborted(
      () => Promise.all([provider.listProcesses({ includeUnrouted: true }), work.emulatorsBusy()]),
      signal
    )
    if (emulators !== false || terminals.some((term) => term.routed === false)) {
      throw new Error('Stop emulator sessions and unresolved terminals before updating')
    }
    return terminals
  }
  const lease = await admission.closeAndCount({ lease: true, signal }, inspect)
  if (!lease.settled) {
    throw new Error('A terminal is still starting. Try again in a moment.')
  }
  try {
    assertReady()
    if (!saveTargets()) {
      throw new Error('Could not write update recovery targets')
    }
    // Only confirmed, inventoried PTYs may be interrupted. No await between the final checks and stop.
    if (lease.value.length) {
      assertReady()
      const deadlineMs = Date.now() + 5_000
      const results = await untilAborted(
        () =>
          Promise.allSettled(
            lease.value.map((term) =>
              provider.shutdown(term.id, {
                expectedIncarnationId: term.incarnationId,
                immediate: true,
                keepHistory: true,
                deadlineMs
              })
            )
          ),
        signal
      )
      if (
        results.some((result) => result.status === 'rejected') ||
        (await inspect()).length !== 0
      ) {
        throw new Error('Could not confirm all terminals stopped. Check the host before retrying.')
      }
    }
    assertReady()
    // Teardown destroys the controller, so wait for its ACK to flush within the exit budget.
    if (!requestMygoUpdateShutdown({ run: () => replyFlushed, deadlineMs: 2_000 })) {
      throw new Error('Local host shutdown handler is unavailable')
    }
    rpc.fenceForIdleStop()
    return true
  } finally {
    lease.release()
  }
}
