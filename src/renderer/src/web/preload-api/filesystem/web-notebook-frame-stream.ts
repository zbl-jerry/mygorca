import type { KernelFrameEvent } from '../../../../../shared/editor/notebooks/notebook-kernel-types'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  pairingRevisionOf,
  requireActiveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../runtime/client/web-runtime-request-registry'

export type NotebookRequest = { controller: AbortController; dispatched: boolean }
export type NotebookSession = NotebookRequest & {
  kernelId: string
  filePath: string
  wireId?: string
  execution?: NotebookRequest
  ready: boolean
}

export type NotebookFrameStream = ReturnType<typeof openNotebookFrameStream>

// Only a kernel start may open a socket. Never retry credentials on a timer.
export function openNotebookFrameStream(deps: {
  hasListeners: () => boolean
  getSession: (wireId: string) => NotebookSession | undefined
  onAbort: (controller: AbortController) => void
  onFrame: (event: KernelFrameEvent) => void
}) {
  const env = requireActiveEnvironment()
  if (!deps.hasListeners() || manuallyDisconnectedEnvironmentIds.has(env.id)) {
    throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  const client = getClientForEnvironment(env)
  const controller = new AbortController()
  const { signal } = controller
  const current = () => {
    const active = webRuntimeState.activeEnvironment
    return (
      !signal.aborted &&
      webRuntimeState.activeClient === client &&
      active?.id === env.id &&
      pairingRevisionOf(active) === pairingRevisionOf(env) &&
      !manuallyDisconnectedEnvironmentIds.has(env.id)
    )
  }
  const assertCurrent = () => {
    if (!current()) {
      controller.abort()
      throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
    }
  }
  const close = () => controller.abort()
  const ready = new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(close, 30_000)
    signal.addEventListener('abort', () => {
      clearTimeout(timeout)
      deps.onAbort(controller)
      reject(new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE))
    })
    const fail = (error: unknown) => {
      reject(error)
      close()
    }
    void client
      .subscribe(
        'notebook.subscribeFrames',
        null,
        {
          onClose: close,
          onTransportInterrupted: close,
          onError: (error) => fail(new Error(error.message)),
          onResponse: (response) => {
            if (!current()) {
              return close()
            }
            if (!response.ok) {
              return fail(new Error(response.error.message))
            }
            const result = response.result
            if (!result || typeof result !== 'object' || !('kind' in result)) {
              return
            }
            if (result.kind === 'ready') {
              if (
                !('streamId' in result) ||
                typeof result.streamId !== 'string' ||
                !result.streamId
              ) {
                return fail(new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE))
              }
              clearTimeout(timeout)
              resolve(result.streamId)
            } else if (
              result.kind === 'frame' &&
              'kernelId' in result &&
              typeof result.kernelId === 'string' &&
              'event' in result &&
              result.event &&
              typeof result.event === 'object' &&
              'frame' in result.event &&
              result.event.frame &&
              typeof result.event.frame === 'object'
            ) {
              const session = deps.getSession(result.kernelId)
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notebook.subscribeFrames emits the host kernel's frame under event.frame.
              const frame = result.event.frame as KernelFrameEvent['frame']
              if (session?.dispatched && (frame.type === 'exit' || session.execution?.dispatched)) {
                deps.onFrame({ kernelId: session.kernelId, frame })
              }
            }
          }
        },
        { signal, assertCurrent }
      )
      .catch(fail)
  })
  const revision = pairingRevisionOf(env)
  async function call<T>(
    method: string,
    args: unknown,
    request: NotebookRequest,
    beforeSend: () => void
  ) {
    const options = {
      // Python can wait 60 seconds for a cold kernel before reporting failure.
      responseTimeoutMs: method === 'notebook.startKernel' ? 75_000 : undefined,
      signal: request.controller.signal,
      beforeSend,
      onDispatched: () => {
        request.dispatched = true
      }
    }
    const response = await callEnvironmentEnvelope<T>(
      env.id,
      method,
      args,
      undefined,
      revision,
      undefined,
      undefined,
      options
    )
    return unwrapRuntimeRpcResult(response)
  }
  return { controller, ready, isCurrent: current, assertCurrent, close, call }
}
