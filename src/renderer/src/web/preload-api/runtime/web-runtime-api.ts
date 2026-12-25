import type { PreloadApi } from '../../../../../preload/api-types'
import type { RuntimeSyncWindowGraph } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  resolveWebExecutionHost,
  callRuntimeEnvelope,
  getRemoteRuntimeStatus
} from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds
} from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'

export function createWebRuntimeApi(): NonNullable<Partial<PreloadApi>['runtime']> {
  return {
    syncAgentStatus: async () => ({ accepted: false, reason: 'superseded' }),
    syncWindowGraph: async (_graph: RuntimeSyncWindowGraph) => getRemoteRuntimeStatus(),
    getStatus: () => getRemoteRuntimeStatus(),
    call: (args) =>
      callRuntimeEnvelope(args.method, args.params, undefined, undefined, args.executionHost),
    subscribe: async (args, callback) => {
      const environment = resolveWebExecutionHost(args.executionHost)
      const subscription = await getClientForEnvironment(environment).subscribe(
        args.method,
        args.params,
        {
          onResponse: callback
        }
      )
      if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
        subscription.unsubscribe()
        throw new Error('runtime_manually_disconnected')
      }
      return subscription
    },
    getTerminalFitOverrides: () => Promise.resolve([]),
    getTerminalDrivers: () => Promise.resolve([]),
    getBrowserDrivers: () => Promise.resolve([]),
    // Why: the web client never hosts a guest webview, so it has nothing to keep paintable.
    getBrowserRemoteViewerPages: () => Promise.resolve([]),
    // Why: client-hosted rows describe pages a paired desktop renders for a host; the web client
    // is never that host.
    getClientHostedBrowserRows: () => Promise.resolve([]),
    restoreTerminalFit: () => Promise.resolve({ restored: false }),
    reclaimBrowserForDesktop: () => Promise.resolve({ reclaimed: false }),
    onTerminalFitOverrideChanged: () => noopUnsubscribe,
    onTerminalDriverChanged: () => noopUnsubscribe,
    onNativeChatLaunchDraftResolved: () => noopUnsubscribe,
    onBrowserDriverChanged: () => noopUnsubscribe,
    onBrowserRemoteViewersChanged: () => noopUnsubscribe,
    onClientHostedBrowserRowsChanged: () => noopUnsubscribe,
    // A web client builds its own view and never reads the host's sidebar feed.
    onSidebarInputsChanged: () => noopUnsubscribe,
    // A web client hears its host's worker notices on the runtime client-event stream.
    onOrchestrationSessionWorkersChanged: () => noopUnsubscribe
  }
}
