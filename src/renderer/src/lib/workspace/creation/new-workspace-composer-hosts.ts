import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import { buildMachineHostRegistry } from '@/runtime/hosts/machine-host-registry'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import {
  expandEquivalentExecutionHostIds,
  type MergedExecutionHost
} from '../../../../../shared/execution-host/managed-orcad-execution-host'

export function buildComposerHosts(
  state: Pick<
    AppState,
    'repos' | 'settings' | 'sshTargetLabels' | 'sshConnectionStates' | 'runtimeEnvironments'
  >,
  runtimeStatusByEnvironmentId: RuntimeStatuses
): ExecutionHostRegistryEntry[] {
  return buildMachineHostRegistry({
    repos: state.repos,
    settings: state.settings,
    hostSource: 'configured-only',
    sshTargetLabels: state.sshTargetLabels,
    sshConnectionStates: state.sshConnectionStates,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    hostLabelOverrides: getHostDisplayLabelOverrides(state.settings)
  })
}

export function resolveComposerHostScope(
  {
    workspaceHostScope: scope,
    visibleWorkspaceHostIds: visible
  }: Pick<AppState, 'workspaceHostScope' | 'visibleWorkspaceHostIds'>,
  getHosts: () => readonly MergedExecutionHost[]
): ExecutionHostScope {
  if (scope === 'all' && !visible?.length) {
    return scope
  }
  const hosts = scope === LOCAL_EXECUTION_HOST_ID || visible?.length ? getHosts() : undefined
  const servingId = hosts?.find((host) => host.id === LOCAL_EXECUTION_HOST_ID)?.mergedIntoHostId
  // One checked machine can store both owner ids, leaving the previous scope unchanged.
  if (
    servingId &&
    visible?.length &&
    visible.every(
      (id) => id === LOCAL_EXECUTION_HOST_ID || canonicalExecutionHostId(id) === servingId
    )
  ) {
    return servingId
  }
  if (scope === 'all') {
    return scope
  }
  const target = scope === LOCAL_EXECUTION_HOST_ID ? (servingId ?? scope) : scope
  if (!visible || visible.includes(scope)) {
    return target
  }

  // A saved filter can name the same machine by a different SSH, server or WSL route.
  const ids = expandEquivalentExecutionHostIds(hosts ?? getHosts(), [
    canonicalExecutionHostId(scope) ?? scope
  ])
  return visible.some((id) => ids.includes(canonicalExecutionHostId(id) ?? id)) ? target : 'all'
}
