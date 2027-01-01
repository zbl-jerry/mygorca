import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startSshApplication } from '../../ssh/application/ssh-application'
import { registerSshShutdownHandler } from '../../ssh/application/ssh-application-context'
import { setSshDesktopHost } from '../../ssh/application/ssh-desktop-host'
import type { SshDesktopHost } from '../../ssh/application/ssh-desktop-host'
// upward-import-ok: headless hosts reuse the desktop SSH shutdown drain and bridge wiring registered over IPC.
import { beginSshShutdown } from '../../ipc/ssh/ssh-shutdown-drain'
// upward-import-ok: headless hosts reuse the desktop SSH shutdown drain and bridge wiring registered over IPC.
import { installSshBridgeBeforeReady } from '../../ipc/ssh/ssh-connect-flow'
type OrcadSshCredentialRequest = {
  requestId: string
  targetId: string
  kind: 'passphrase' | 'password' | 'keyboard-interactive'
  detail: string
  echo?: boolean
}

function readCredentialRequest(payload: unknown): OrcadSshCredentialRequest | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  if (
    !('requestId' in payload) ||
    typeof payload.requestId !== 'string' ||
    !('targetId' in payload) ||
    typeof payload.targetId !== 'string' ||
    !('kind' in payload) ||
    (payload.kind !== 'passphrase' &&
      payload.kind !== 'password' &&
      payload.kind !== 'keyboard-interactive') ||
    !('detail' in payload) ||
    typeof payload.detail !== 'string'
  ) {
    return null
  }
  const echo = 'echo' in payload && typeof payload.echo === 'boolean' ? payload.echo : undefined
  return {
    requestId: payload.requestId,
    targetId: payload.targetId,
    kind: payload.kind,
    detail: payload.detail,
    ...(echo === undefined ? {} : { echo })
  }
}

function createOrcadSshDesktopHost(runtime: OrcaRuntimeService): SshDesktopHost {
  return {
    publish(channel, payload) {
      if (channel === 'ssh:credential-request') {
        const request = readCredentialRequest(payload)
        if (!request) {
          return false
        }
        runtime.parts.events.emitClientEvent({ type: 'sshCredentialRequest', ...request })
        return true
      }
      if (channel === 'ssh:credential-resolved') {
        if (
          typeof payload !== 'object' ||
          payload === null ||
          !('requestId' in payload) ||
          typeof payload.requestId !== 'string'
        ) {
          return false
        }
        runtime.parts.events.emitClientEvent({
          type: 'sshCredentialResolved',
          requestId: payload.requestId
        })
        return true
      }
      return false
    },
    hasDocument: () => false,
    reposChanged: () => runtime.parts.events.notifyReposChanged(),
    onHostResume: () => () => {},
    loadRuntimeTransports: async () => ({ invalidateRuntimeEnvironmentTransport: () => {} }),
    clearTargetBrowserStorage: async () => {}
  }
}

/** Headless hosts own the SSH target/connection stack the desktop adapter registers over IPC. */
export async function startOrcadSshApplication(
  runtime: OrcaRuntimeService,
  store: Store
): Promise<() => Promise<void>> {
  registerSshShutdownHandler(beginSshShutdown)
  setSshDesktopHost(createOrcadSshDesktopHost(runtime))
  try {
    await startSshApplication({
      store,
      runtime,
      // RPC serves SSH_APPLICATION_REQUESTS from the application's own handler map.
      register: () => {},
      beforeReady: () => installSshBridgeBeforeReady(store, runtime)
    })
  } catch (error) {
    registerSshShutdownHandler(null)
    setSshDesktopHost(null)
    throw error
  }
  return async () => {
    await beginSshShutdown()
    registerSshShutdownHandler(null)
    setSshDesktopHost(null)
  }
}
