import {
  RuntimeConnectionChangedBeforeSendError,
  unwrapRuntimeRpcResult
} from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { PreloadApi } from '../../../../../preload/api-types'
import type { WebRuntimeSubscribeOptions } from './web-runtime-subscription-contract'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getClientForEnvironment,
  observeWebRuntimeStatus,
  manuallyDisconnectedEnvironmentIds,
  manuallyDisconnectedResponse,
  requireActiveEnvironment,
  resolveEnvironment,
  runtimeCallQueuePool,
  updateEnvironmentFromResponse
} from './web-runtime-session'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from './web-runtime-request-registry'

export type WebRuntimeResultCaller = typeof callRuntimeResult
export type WebRuntimeEnvelopeCaller = typeof callRuntimeEnvelope

export function resolveWebExecutionHost(executionHost?: string) {
  if (executionHost === undefined || executionHost === 'local') {
    return requireActiveEnvironment()
  }
  const host = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
  if (host?.kind !== 'runtime' || toRuntimeExecutionHostId(host.environmentId) !== executionHost) {
    throw new Error('Unsupported Web execution host')
  }
  const environment = resolveEnvironment(host.environmentId)
  // A display name or the selector "active" is not proof of ownership.
  if (environment.id !== host.environmentId) {
    throw new Error('Unknown Web execution host')
  }
  return environment
}

export async function callRuntimeEnvelope<TResult = unknown>(
  method: string,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs?: number,
  executionHost?: ExecutionHostId
): Promise<RuntimeRpcResponse<TResult>> {
  const environment = resolveWebExecutionHost(executionHost)
  return callEnvironmentEnvelope(
    environment.id,
    method,
    params,
    timeoutMs,
    environment.pairingRevision ?? environment.createdAt,
    undefined,
    undefined,
    responseTimeoutMs === undefined ? undefined : { responseTimeoutMs }
  )
}

export function assertEnvironmentPairing(selector: string, expectedRevision?: number): void {
  const current = resolveEnvironment(selector)
  if (
    expectedRevision !== undefined &&
    (current.pairingRevision ?? current.createdAt) !== expectedRevision
  ) {
    throw new RuntimeConnectionChangedBeforeSendError(
      'The paired Orca server changed while the request was in progress.'
    )
  }
}

/** Per client (epochs restart with each client): the connection whose runtime last answered a status probe. */
const probedConnections = new WeakMap<object, { epoch: number; runtimeId: string }>()

function responseRuntimeId(response: unknown): string | undefined {
  if (typeof response !== 'object' || response === null || !('_meta' in response)) {
    return undefined
  }
  const meta: unknown = response._meta
  return typeof meta === 'object' && meta !== null && 'runtimeId' in meta
    ? typeof meta.runtimeId === 'string'
      ? meta.runtimeId
      : undefined
    : undefined
}

type RuntimeClient = ReturnType<typeof getClientForEnvironment>

async function probeRuntimeStatus(
  client: RuntimeClient,
  params: unknown,
  timeoutMs: number | undefined,
  force?: true,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<unknown>> {
  const epoch = client.connectionEpoch
  const response = await client.call('status.get', params, {
    timeoutMs,
    signal,
    ...(force ? { force } : {})
  })
  const runtimeId = responseRuntimeId(response)
  if (response.ok && runtimeId && client.connectionEpoch === epoch) {
    probedConnections.set(client, { epoch, runtimeId })
  }
  return response
}

/** Pin capability-shaped requests to the probed connection; clients reconnect internally, and probes outside this wrapper provide no proof, so re-probe stale/missing evidence. */
async function callPinnedToRuntime(
  client: RuntimeClient,
  method: string,
  params: unknown,
  timeoutMs: number | undefined,
  expectedEnvironmentRuntimeId: string | undefined,
  forceStatusProbe?: true,
  callOptions?: { signal?: AbortSignal; onDispatched?: () => void; responseTimeoutMs?: number }
): Promise<RuntimeRpcResponse<unknown>> {
  if (method === 'status.get') {
    return probeRuntimeStatus(client, params, timeoutMs, forceStatusProbe, callOptions?.signal)
  }
  if (expectedEnvironmentRuntimeId === undefined) {
    return client.call(method, params, {
      timeoutMs,
      ...(callOptions?.responseTimeoutMs !== undefined
        ? { responseTimeoutMs: callOptions.responseTimeoutMs }
        : {}),
      signal: callOptions?.signal,
      onDispatched: callOptions?.onDispatched
    })
  }
  if (probedConnections.get(client)?.epoch !== client.connectionEpoch) {
    await probeRuntimeStatus(client, undefined, timeoutMs, undefined, callOptions?.signal)
  }
  const probed = probedConnections.get(client)
  if (probed?.runtimeId !== expectedEnvironmentRuntimeId) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  return client.call(method, params, {
    timeoutMs,
    ...(callOptions?.responseTimeoutMs !== undefined
      ? { responseTimeoutMs: callOptions.responseTimeoutMs }
      : {}),
    signal: callOptions?.signal,
    expectedConnectionEpoch: probed.epoch,
    expectedRuntimeId: expectedEnvironmentRuntimeId,
    onDispatched: callOptions?.onDispatched
  })
}

export async function callEnvironmentEnvelope<TResult = unknown>(
  selector: string,
  method: string,
  params?: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  expectedEnvironmentRuntimeId?: string,
  forceStatusProbe?: true,
  callOptions?: { signal?: AbortSignal; onDispatched?: () => void; responseTimeoutMs?: number }
): Promise<RuntimeRpcResponse<TResult>> {
  const environment = resolveEnvironment(selector)
  const revision =
    expectedEnvironmentPairingRevision ?? environment.pairingRevision ?? environment.createdAt
  const assertPairing = () => assertEnvironmentPairing(environment.id, revision)
  assertPairing()
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  const response = await runtimeCallQueuePool.enqueue(
    environment.id,
    method,
    () => {
      assertPairing()
      if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
        return Promise.resolve(manuallyDisconnectedResponse(environment))
      }
      return callPinnedToRuntime(
        getClientForEnvironment(environment),
        method,
        params,
        timeoutMs,
        expectedEnvironmentRuntimeId,
        forceStatusProbe,
        callOptions
      )
    },
    0,
    callOptions?.signal,
    params
  )
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  assertPairing()
  updateEnvironmentFromResponse(environment, response)
  return response as RuntimeRpcResponse<TResult>
}

export async function callRuntimeResult<TResult>(
  method: string,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs?: number,
  executionHost?: ExecutionHostId
): Promise<TResult> {
  return unwrapRuntimeRpcResult(
    await callRuntimeEnvelope<TResult>(method, params, timeoutMs, responseTimeoutMs, executionHost)
  )
}

export async function callRuntimeResultWithOwner<TResult>(
  method: string,
  params?: unknown,
  timeoutMs?: number,
  executionHost?: ExecutionHostId
): Promise<{ result: TResult; hostId: ExecutionHostId; environmentId: string }> {
  const environmentId = resolveWebExecutionHost(executionHost).id
  const result = await callRuntimeResult<TResult>(
    method,
    params,
    timeoutMs,
    undefined,
    toRuntimeExecutionHostId(environmentId)
  )
  return { result, hostId: toRuntimeExecutionHostId(environmentId), environmentId }
}

export function withRuntimeRepoOwner(repo: Repo, hostId: ExecutionHostId): Repo {
  return { ...repo, executionHostId: hostId }
}

export function withRuntimeRepoMutationOwner(
  result: { repo: Repo } | { error: string },
  hostId: ExecutionHostId
): { repo: Repo } | { error: string } {
  return 'repo' in result ? { ...result, repo: withRuntimeRepoOwner(result.repo, hostId) } : result
}

export function withRuntimeWorktreeOwner<T extends Worktree>(
  worktree: T,
  hostId: ExecutionHostId
): T {
  const runtimeOwner = parseExecutionHostId(hostId)
  if (runtimeOwner?.kind !== 'runtime') {
    return worktree
  }
  return { ...worktree, runtimeOwnerEnvironmentId: runtimeOwner.environmentId }
}

export async function getRemoteRuntimeStatus(
  executionHost?: ExecutionHostId
): Promise<RuntimeStatus> {
  return callRuntimeResult<RuntimeStatus>('status.get', undefined, 15_000, undefined, executionHost)
}

export function pinnedWebSubscriptionOptions(
  selector: string,
  expectedRevision?: number,
  expectedRuntimeId?: string
): Pick<WebRuntimeSubscribeOptions, 'expectedEnvironmentRuntimeId' | 'beforeSend'> {
  return expectedRuntimeId === undefined
    ? {}
    : {
        expectedEnvironmentRuntimeId: expectedRuntimeId,
        beforeSend: () => {
          assertEnvironmentPairing(selector, expectedRevision)
          if (manuallyDisconnectedEnvironmentIds.has(resolveEnvironment(selector).id)) {
            throw new Error('runtime_manually_disconnected')
          }
        }
      }
}

export const callWebRuntimeEnvironment: PreloadApi['runtimeEnvironments']['call'] = ({
  selector,
  method,
  params,
  timeoutMs,
  responseTimeoutMs,
  expectedEnvironmentPairingRevision,
  expectedEnvironmentRuntimeId
}) =>
  callEnvironmentEnvelope(
    selector,
    method,
    params,
    timeoutMs,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId,
    undefined,
    responseTimeoutMs !== undefined ? { responseTimeoutMs } : undefined
  )

export const getWebRuntimeStatus: PreloadApi['runtimeEnvironments']['getStatus'] = ({
  selector,
  timeoutMs,
  observeOnly,
  force
}) =>
  observeOnly
    ? observeWebRuntimeStatus(selector, timeoutMs, force)
    : callEnvironmentEnvelope<RuntimeStatus>(
        selector,
        'status.get',
        undefined,
        timeoutMs,
        undefined,
        undefined,
        force
      )
