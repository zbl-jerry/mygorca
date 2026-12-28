import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../shared/execution-host/execution-host-registry'
import type { ExecutionHostRegistryEntry } from '../../../../shared/execution-host/execution-host-registry-entry'
import type { MergedExecutionHost } from '../../../../shared/execution-host/managed-orcad-execution-host'
import { getMygoLocalEnvironmentId } from './mygo-local-host'

export function isLocalMachineHost(host: MergedExecutionHost): boolean {
  return (
    host.id === LOCAL_EXECUTION_HOST_ID ||
    host.aliasHostIds?.includes(LOCAL_EXECUTION_HOST_ID) === true
  )
}

export function buildMachineHostRegistry(
  args: Parameters<typeof buildExecutionHostRegistry>[0]
): ExecutionHostRegistryEntry[] {
  const hosts = buildExecutionHostRegistry(args)
  const environmentId = getMygoLocalEnvironmentId(args.runtimeEnvironments)
  if (!environmentId) {
    return hosts
  }
  const runtimeId = toRuntimeExecutionHostId(environmentId)
  const local = hosts.find((host) => host.id === LOCAL_EXECUTION_HOST_ID)
  const runtime = hosts.find((host) => host.id === runtimeId)
  if (!local || !runtime || runtime.mergedIntoHostId) {
    return hosts
  }
  // Show the serving route with its real health; keep both ids for saved scopes and ownership.
  const override = args.hostLabelOverrides?.get(runtimeId)
  const label = override ?? local.label
  const isDefaultLocalLabel = !override && local.isDefaultLocalLabel
  return hosts.map((host) => {
    if (host === local) {
      return { ...host, label, isDefaultLocalLabel, mergedIntoHostId: runtimeId }
    }
    if (host === runtime) {
      return {
        ...host,
        label,
        isDefaultLocalLabel,
        detail: local.detail,
        aliasHostIds: [...(host.aliasHostIds ?? []), local.id]
      }
    }
    return host
  })
}
