import type { MygoWork } from './mygo-work'
import { prepareUpdateRecovery } from './mygo-update-recovery'
import { hasMygoUpdateShutdown, requestMygoUpdateShutdown } from './host-lifecycle/orcad-lifecycle'
import {
  acquireOrcadStopAdmissionCloseLease,
  holdOrcadTerminalAdmissionUntilExit
} from './host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { untilAborted } from './updates/orcad-terminal-restart-safety'
import { getLocalPtyProvider } from '../providers/pty/registry'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'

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
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(arg)) {
    throw new Error(`Invalid target update version: ${arg}`)
  }
  if (work.hasStagedMigration()) {
    throw new Error('Finish staged data migration before updating')
  }
  if (!authorized()) {
    throw new Error('Desktop controller authorization lost')
  }
  if (!hasMygoUpdateShutdown()) {
    throw new Error('Local host shutdown handler is unavailable')
  }
  const signal = AbortSignal.timeout(15000)
  const saveTargets = await prepareUpdateRecovery(root, arg, device)
  // Fence new spawns while tearing down active PTYs; release the lease if shutdown cannot be committed.
  const releaseLease = acquireOrcadStopAdmissionCloseLease()
  try {
    const provider = getLocalPtyProvider()
    const terminals = await untilAborted(() => provider.listProcesses(), signal).catch(() => [])
    if (terminals.length > 0) {
      const deadlineMs = Date.now() + 5000
      await Promise.allSettled(
        terminals.map((term) =>
          provider.shutdown(term.id, { immediate: true, keepHistory: true, deadlineMs })
        )
      )
    }
    if (!authorized()) {
      throw new Error('Desktop controller authorization lost')
    }
    if (!saveTargets()) {
      throw new Error('Could not write update recovery targets')
    }
    if (!requestMygoUpdateShutdown()) {
      throw new Error('Local host shutdown handler is unavailable')
    }
    holdOrcadTerminalAdmissionUntilExit()
    rpc.fenceForIdleStop()
    return true
  } catch (error) {
    releaseLease()
    throw error
  }
}
