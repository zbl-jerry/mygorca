import type { PreloadApi } from '../../../../../preload/api-types'
import type { SshApi } from '../../../../../preload/api/ssh/ssh-api'
import { EMPTY_PTY_MAIN_DELIVERY_DIAGNOSTICS } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import type {
  SshTarget,
  SshTargetCreateInput,
  SshTargetUpdateInput
} from '#shared/remote-runtime/ssh/ssh-types'
import type {
  SshEditableTarget,
  SshEditableTargetInput
} from '#shared/remote-runtime/ssh/ssh-target-management'
import { isMygoLocalRuntimeEnvironment } from '@/web/mygo'
import {
  notifyRuntimeSshTargetRemoved,
  subscribeRuntimeSshCredentialRequest,
  subscribeRuntimeSshCredentialResolved,
  subscribeRuntimeSshStateChanged,
  subscribeRuntimeSshTargetRemoved
} from '@/runtime/hosts/ssh/runtime-ssh-events'
import { translate } from '@/i18n/i18n'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'

export function createPtyApi(): NonNullable<Partial<PreloadApi>['pty']> {
  return {
    spawn: () => Promise.reject(new Error('Local PTYs are unavailable in the web client.')),
    attachPane: () => Promise.reject(new Error('Local PTYs are unavailable in the web client.')),
    write: () => {},
    writeAccepted: () => Promise.resolve(false),
    resize: () => {},
    claimViewport: () => {},
    // Web clients have no local PTYs; runtime attention arrives through terminal.list.
    getTerminalAttention: () => Promise.resolve({}),
    reportGeometry: () => {},
    signal: () => {},
    // Web panes clear the host buffer via the terminal.clearBuffer runtime RPC.
    clearBuffer: () => {},
    // Likewise terminal.resetInputModes.
    resetInputModes: () => {},
    kill: async () => false as const,
    sleepAdmitted: () => Promise.resolve({ admitted: true, terminalHandle: null }),
    killFenced: () => Promise.resolve({ outcome: 'refused', reason: 'unsupported' }),
    ackColdRestore: () => {},
    // Web panes never transit main's hidden-delivery gate, so there is no drop latch.
    ackHiddenOutputRestoreApplied: () => {},
    ackData: () => {},
    onDeliveryResyncRequest: () => noopUnsubscribe,
    respondDeliveryResync: () => {},
    // Why: web terminals bypass main's delivery gate; a zero-in-flight reply keeps the watchdog idle.
    reportRendererDeliveryState: () =>
      Promise.resolve({ inFlightTotalChars: 0, inFlightPtyCount: 0, msSinceLastAck: null }),
    getPtyDataListenerCount: () => 0,
    rendererDispatcherReady: () => {},
    setActiveRendererPty: () => {},
    setRendererPtyVisible: () => {},
    prioritizeRestore: () => {},
    setHiddenRendererPty: () => {},
    setPtyDeliveryInterest: () => {},
    // Why: remote-runtime PTYs are never hidden-gate markable, so there's no main-side responder to feed.
    publishTerminalViewAttributes: () => {},
    hasChildProcesses: () => Promise.resolve(false),
    getForegroundProcess: () => Promise.resolve(null),
    inspectProcess: () => Promise.reject(new Error('terminal_liveness_unavailable')),
    cancelRunningWorkCheck: () => {},
    // Why: paired web panes cannot provide a local post-boundary process scan.
    confirmForegroundProcess: () => Promise.resolve(null),
    confirmMouseTrackingStale: () => Promise.resolve(false),
    isPromptEditorOpen: () => Promise.resolve(false),
    // Why: a paired client's terminals belong to the host, whose Codex settings this client does not own.
    isCodexOnSharedServer: () => Promise.resolve({ joined: false }),
    disableCodexSharedServerAutoStart: () => Promise.resolve(false),
    stopCodexSharedServer: () => Promise.resolve(false),
    openedBeforeClaudeAccounts: () => Promise.resolve(false),
    claudeDiffPanelMayAutoOpen: () => Promise.resolve(false),
    // Why: the paired host owns its daemons; this client has none to stop.
    readNewerDaemonHeldScreen: () => Promise.resolve(null),
    reopenNewerDaemonTerminals: () => Promise.resolve({ reopened: false }),
    getCwd: () => Promise.resolve('~'),
    getSize: () => Promise.resolve(null),
    listSessions: () => Promise.resolve([]),
    getAuthoritativeBufferSnapshotCapabilities: (ids) =>
      Promise.resolve(ids.map((id) => ({ id, authoritative: false }))),
    hasPty: () => Promise.resolve(null),
    // Why: no local main owns a paired client's session, so the move stays in this window.
    moveLeafToNewTab: () => Promise.resolve({ status: 'not_held' }),
    getMainBufferSnapshot: () => Promise.resolve(null),
    getPlaceholderImages: () => Promise.resolve([]),
    // Why: remote-runtime PTYs skip local main (no side-effect source); renderer byte parsing stays authoritative.
    onSideEffect: () => noopUnsubscribe,
    getSideEffectSnapshot: () => Promise.resolve(null),
    getRendererDeliveryDebugSnapshot: () =>
      Promise.resolve({
        pendingPtyCount: 0,
        pendingChars: 0,
        maxPendingCharsByPty: 0,
        rendererInFlightPtyCount: 0,
        rendererInFlightChars: 0,
        maxRendererInFlightCharsByPty: 0,
        activeRendererPtyCount: 0,
        flushScheduled: false,
        peakPendingChars: 0,
        peakMaxPendingCharsByPty: 0,
        peakRendererInFlightChars: 0,
        peakMaxRendererInFlightCharsByPty: 0,
        ackGatedFlushSkipCount: 0,
        hiddenDeliveryGatedPtyCount: 0,
        hiddenDeliveryGatedVisiblePtyCount: 0,
        hiddenDeliveryGatedActivePtyCount: 0,
        deliveryInterestPtyCount: 0,
        hiddenDeliveryDroppedChars: 0,
        hiddenDeliveryDroppedChunks: 0,
        pendingDroppedChars: 0,
        diagnostics: EMPTY_PTY_MAIN_DELIVERY_DIAGNOSTICS,
        rendererLifecycleResetCount: 0,
        lastLifecycleResetClearedChars: 0,
        rendererPtyDispatcherReady: false,
        rendererDispatcherReadyForcedCount: 0
      }),
    resetRendererDeliveryDebug: () => Promise.resolve(),
    onData: () => noopUnsubscribe,
    onReplay: () => noopUnsubscribe,
    onModelRestoreNeeded: () => noopUnsubscribe,
    onHiddenOutputActivity: () => noopUnsubscribe,
    onExit: () => noopUnsubscribe,
    onSpawned: () => noopUnsubscribe,
    onSerializeBufferRequest: () => noopUnsubscribe,
    onClearBufferRequest: () => noopUnsubscribe,
    onResetInputModesRequest: () => noopUnsubscribe,
    sendSerializedBuffer: () => {},
    declarePendingPaneSerializer: () => Promise.resolve(0),
    settlePaneSerializer: () => Promise.resolve(),
    clearPendingPaneSerializer: () => Promise.resolve(),
    reportRendererSerializerReady: () => Promise.resolve(),
    management: {
      asyncIoHealth: () => Promise.resolve({ state: 'unsupported' as const }),
      listSessions: () => Promise.resolve({ sessions: [], degraded: false, olderHosts: [] }),
      killAll: () => Promise.resolve({ killedCount: 0, remainingCount: 0, killedSessionIds: [] }),
      killOne: () => Promise.resolve({ success: false }),
      killOlderHostSessions: () => Promise.resolve({ killedCount: 0, remainingCount: 0 }),
      restart: () => Promise.resolve({ success: false, reason: 'failed' }),
      // Why: web clients can't inspect the host daemon's pid record; 'unknown' keeps the banner hidden.
      macTccAttribution: () =>
        Promise.resolve({ health: 'unknown' as const, folderAccessMismatch: null }),
      // Why: the TCC row belongs to the host's app bundle, which a web client cannot reach.
      resetFolderAccess: () => Promise.resolve({ outcome: 'unsupported' as const }),
      // Why: the host daemon's /proc evidence is not reachable from a web client.
      severedDaemon: () => Promise.resolve({ severed: null }),
      unkeptTerminals: () => Promise.resolve({ unkept: false }),
      confirmSilentRestart: () => Promise.resolve(null),
      restartSeveredDaemon: () =>
        Promise.resolve({ status: 'refused' as const, reason: 'not-severed' as const })
    }
  }
}

function isLocalSshManagementAvailable(): boolean {
  return isMygoLocalRuntimeEnvironment(requireActiveEnvironmentOrNull())
}

function assertLocalSshManagementAvailable(): void {
  if (!isLocalSshManagementAvailable()) {
    throw new Error('SSH target management is unavailable in the web client.')
  }
}

function toSshTarget(target: SshEditableTarget): SshTarget {
  const {
    connected: _connected,
    connectionStatus: _connectionStatus,
    remotePlatform: _remotePlatform,
    managedServer: _managedServer,
    ...rest
  } = target
  return rest
}

function toSshEditableTargetInput(target: SshTargetCreateInput): SshEditableTargetInput {
  return {
    label: target.label,
    host: target.host,
    port: target.port,
    username: target.username,
    ...(target.configHost !== undefined ? { configHost: target.configHost } : {}),
    ...(target.identityFile !== undefined ? { identityFile: target.identityFile } : {}),
    ...(target.identityAgent !== undefined ? { identityAgent: target.identityAgent } : {}),
    ...(target.identitiesOnly !== undefined ? { identitiesOnly: target.identitiesOnly } : {}),
    ...(target.gssapiAuthentication !== undefined
      ? { gssapiAuthentication: target.gssapiAuthentication }
      : {}),
    ...(target.proxyCommand !== undefined ? { proxyCommand: target.proxyCommand } : {}),
    ...(target.jumpHost !== undefined ? { jumpHost: target.jumpHost } : {}),
    ...(target.relayGracePeriodSeconds !== undefined
      ? { relayGracePeriodSeconds: target.relayGracePeriodSeconds }
      : {}),
    ...(target.systemSshConnectionReuse !== undefined
      ? { systemSshConnectionReuse: target.systemSshConnectionReuse }
      : {}),
    ...(target.systemSshProxyConnectionReuse !== undefined
      ? { systemSshProxyConnectionReuse: target.systemSshProxyConnectionReuse }
      : {}),
    ...(target.remoteRuntime !== undefined ? { remoteRuntime: target.remoteRuntime } : {}),
    ...(target.allowRemoteCliControl !== undefined
      ? { allowRemoteCliControl: target.allowRemoteCliControl }
      : {}),
    ...(target.reconnectOnLaunch !== undefined
      ? { reconnectOnLaunch: target.reconnectOnLaunch }
      : {})
  }
}

function mergeSshTargetUpdate(
  current: SshEditableTarget,
  updates: SshTargetUpdateInput
): SshEditableTargetInput {
  const configHost = 'configHost' in updates ? updates.configHost : current.configHost
  const identityFile = 'identityFile' in updates ? updates.identityFile : current.identityFile
  const identityAgent = 'identityAgent' in updates ? updates.identityAgent : current.identityAgent
  const identitiesOnly =
    'identitiesOnly' in updates ? updates.identitiesOnly : current.identitiesOnly
  const gssapiAuthentication =
    'gssapiAuthentication' in updates ? updates.gssapiAuthentication : current.gssapiAuthentication
  const proxyCommand = 'proxyCommand' in updates ? updates.proxyCommand : current.proxyCommand
  const jumpHost = 'jumpHost' in updates ? updates.jumpHost : current.jumpHost
  const relayGracePeriodSeconds =
    'relayGracePeriodSeconds' in updates
      ? updates.relayGracePeriodSeconds
      : current.relayGracePeriodSeconds
  const systemSshConnectionReuse =
    'systemSshConnectionReuse' in updates
      ? updates.systemSshConnectionReuse
      : current.systemSshConnectionReuse
  const systemSshProxyConnectionReuse =
    'systemSshProxyConnectionReuse' in updates
      ? updates.systemSshProxyConnectionReuse
      : current.systemSshProxyConnectionReuse
  const remoteRuntime = 'remoteRuntime' in updates ? updates.remoteRuntime : current.remoteRuntime
  const allowRemoteCliControl =
    'allowRemoteCliControl' in updates
      ? updates.allowRemoteCliControl
      : current.allowRemoteCliControl
  const reconnectOnLaunch =
    'reconnectOnLaunch' in updates ? updates.reconnectOnLaunch : current.reconnectOnLaunch
  return {
    label: updates.label ?? current.label,
    host: updates.host ?? current.host,
    port: updates.port ?? current.port,
    username: updates.username !== undefined ? updates.username : current.username,
    ...(configHost !== undefined ? { configHost } : {}),
    ...(identityFile !== undefined ? { identityFile } : {}),
    ...(identityAgent !== undefined ? { identityAgent } : {}),
    ...(identitiesOnly !== undefined ? { identitiesOnly } : {}),
    ...(gssapiAuthentication !== undefined ? { gssapiAuthentication } : {}),
    ...(proxyCommand !== undefined ? { proxyCommand } : {}),
    ...(jumpHost !== undefined ? { jumpHost } : {}),
    ...(relayGracePeriodSeconds !== undefined ? { relayGracePeriodSeconds } : {}),
    ...(systemSshConnectionReuse !== undefined ? { systemSshConnectionReuse } : {}),
    ...(systemSshProxyConnectionReuse !== undefined ? { systemSshProxyConnectionReuse } : {}),
    ...(remoteRuntime !== undefined ? { remoteRuntime } : {}),
    ...(allowRemoteCliControl !== undefined ? { allowRemoteCliControl } : {}),
    ...(reconnectOnLaunch !== undefined ? { reconnectOnLaunch } : {})
  }
}

function createSshCredentialApi(): Pick<
  SshApi,
  'onCredentialRequest' | 'onCredentialResolved' | 'submitCredential'
> {
  return {
    onCredentialRequest: (callback) =>
      subscribeRuntimeSshCredentialRequest((environmentId, request) => {
        if (environmentId === requireActiveEnvironmentOrNull()?.id) {
          callback(request)
        }
      }),
    onCredentialResolved: (callback) =>
      subscribeRuntimeSshCredentialResolved((environmentId, requestId) => {
        if (environmentId === requireActiveEnvironmentOrNull()?.id) {
          callback({ requestId })
        }
      }),
    submitCredential: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return
      }
      await callRuntimeResult('ssh.submitCredential', {
        requestId: args.requestId,
        value: args.value
      })
    }
  }
}

export function createSshApi(): NonNullable<Partial<PreloadApi>['ssh']> {
  return {
    // Paired host owns SSH; route state/reconnect through runtime RPC, and manage hosts when this MyGo client owns the local server.
    listTargets: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return []
      }
      if (isLocalSshManagementAvailable()) {
        const { targets } = await callRuntimeResult('ssh.listEditableTargets')
        return targets.map(toSshTarget)
      }
      const { targets } = await callRuntimeResult<{ targets: SshTarget[] }>(
        'ssh.listTargetSummaries'
      )
      return targets
    },
    listRemovedTargetLabels: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return {}
      }
      const { labels } = await callRuntimeResult('ssh.listRemovedTargetLabels')
      return labels
    },
    addTarget: async (args) => {
      assertLocalSshManagementAvailable()
      const result = await callRuntimeResult('ssh.addTarget', {
        target: toSshEditableTargetInput(args.target)
      })
      return { target: toSshTarget(result.target), repoReadoptions: result.repoReadoptions }
    },
    updateTarget: async (args) => {
      assertLocalSshManagementAvailable()
      const { targets } = await callRuntimeResult('ssh.listEditableTargets')
      const current = targets.find((target) => target.id === args.id)
      if (!current) {
        throw new Error(`SSH target not found: ${args.id}`)
      }
      const result = await callRuntimeResult('ssh.updateTarget', {
        targetId: args.id,
        target: mergeSshTargetUpdate(current, args.updates)
      })
      return toSshTarget(result.target)
    },
    removeTarget: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return
      }
      const environmentId = requireActiveEnvironmentOrNull()?.id
      await callRuntimeResult('ssh.removeTarget', { targetId: args.id })
      if (environmentId) {
        notifyRuntimeSshTargetRemoved(environmentId, args.id)
      }
    },
    // Refuses, so the web client never forgets workspaces for a removal it cannot make.
    removeTargetWithProjects: async (args) => {
      assertLocalSshManagementAvailable()
      const environmentId = requireActiveEnvironmentOrNull()?.id
      const result = await callRuntimeResult('ssh.removeTargetWithProjects', {
        targetId: args.id,
        projectIds: args.projectIds,
        worktreeIds: args.worktreeIds,
        ...(args.workspaceDisplayNames !== undefined
          ? { workspaceDisplayNames: args.workspaceDisplayNames }
          : {})
      })
      if (environmentId && result.removeError === undefined) {
        notifyRuntimeSshTargetRemoved(environmentId, args.id)
      }
      return {
        failedIds: result.failedIds,
        ...(result.removeError !== undefined ? { removeError: result.removeError } : {}),
        ...(result.cleanupError !== undefined ? { cleanupError: result.cleanupError } : {})
      }
    },
    checkRemoveTarget: async (args) => {
      assertLocalSshManagementAvailable()
      await callRuntimeResult('ssh.checkRemoveTarget', { targetId: args.id })
    },
    importConfig: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return { targets: [], repoReadoptions: [] }
      }
      const result = await callRuntimeResult('ssh.importConfig', args ?? {})
      return {
        targets: result.targets.map(toSshTarget),
        repoReadoptions: result.repoReadoptions
      }
    },
    listConfigHosts: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return {
          hosts: [],
          totalHostCount: 0,
          newHostCount: 0,
          matchCount: 0,
          hasMore: false
        }
      }
      return callRuntimeResult('ssh.listConfigHosts', {
        ...(args?.query !== undefined ? { query: args.query } : {}),
        ...(args?.refresh !== undefined ? { refresh: args.refresh } : {})
      })
    },
    resolveConfigHost: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return null
      }
      const { host } = await callRuntimeResult('ssh.resolveConfigHost', { alias: args.alias })
      return host
    },
    connect: async (args) => {
      const { state } = await callRuntimeResult('ssh.connect', {
        targetId: args.targetId,
        automatic: args.automatic
      })
      return state
    },
    disconnect: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return
      }
      await callRuntimeResult('ssh.disconnect', { targetId: args.targetId })
    },
    getState: async (args) => {
      if (!requireActiveEnvironmentOrNull()) {
        return null
      }
      const { state } = await callRuntimeResult('ssh.getState', { targetId: args.targetId })
      return state
    },
    needsPassphrasePrompt: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return false
      }
      const { needed } = await callRuntimeResult('ssh.needsPassphrasePrompt', {
        targetId: args.targetId
      })
      return needed
    },
    testConnection: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return {
          success: false,
          error: translate('auto.web.web.preload.api.31bfe8ae1a', 'Unavailable in the web client.')
        }
      }
      return callRuntimeResult('ssh.testConnection', { targetId: args.targetId })
    },
    onStateChanged: (callback) =>
      subscribeRuntimeSshStateChanged((environmentId, targetId, state) => {
        if (environmentId === requireActiveEnvironmentOrNull()?.id) {
          callback({ targetId, state })
        }
      }),
    onTargetRemoved: (callback) =>
      subscribeRuntimeSshTargetRemoved((environmentId, targetId) => {
        if (environmentId === requireActiveEnvironmentOrNull()?.id) {
          callback({ targetId })
        }
      }),
    addPortForward: () =>
      Promise.reject(new Error('SSH port forwarding is unavailable in the web client.')),
    updatePortForward: () =>
      Promise.reject(new Error('SSH port forwarding is unavailable in the web client.')),
    // Explicit undefined keeps the web fallback proxy from claiming a browser can forward ports.
    ensurePortForward: undefined,
    removePortForward: () => Promise.resolve(null),
    listPortForwards: () => Promise.resolve([]),
    listUnrestoredPortForwards: () => Promise.resolve([]),
    removeSavedPortForward: () => Promise.resolve(),
    listDetectedPorts: () => Promise.resolve([]),
    onPortForwardsChanged: () => noopUnsubscribe,
    onDetectedPortsChanged: () => noopUnsubscribe,
    browseDir: async (args) => {
      if (!isLocalSshManagementAvailable()) {
        return { entries: [], resolvedPath: '', pathFlavor: 'posix' }
      }
      return callRuntimeResult('ssh.browseDir', {
        targetId: args.targetId,
        dirPath: args.dirPath
      })
    },
    ...createSshCredentialApi()
  }
}
