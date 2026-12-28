import type { FilesystemApi } from '../../../../../preload/api/filesystem/filesystem-api'
import type {
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment,
  PythonEnvironments
} from '../../../../../shared/editor/notebooks/notebook-kernel-types'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callEnvironmentEnvelope, callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  pairingRevisionOf,
  requireActiveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../runtime/client/web-runtime-request-registry'

export function createWebNotebookApi(): FilesystemApi['notebook'] {
  const listeners = new Set<(event: KernelFrameEvent) => void>()
  type Request = { controller: AbortController; dispatched: boolean }
  type Session = Request & {
    kernelId?: string
    execution?: Request
    ready: boolean
  }
  const newRequest = (): Request => ({ controller: new AbortController(), dispatched: false })
  const sessions = new Map<string, Session>()
  let generation = 0
  let stream: ReturnType<typeof openFrames> | undefined

  function forget(filePath: string): void {
    const session = sessions.get(filePath)
    sessions.delete(filePath)
    session?.controller.abort()
    session?.execution?.controller.abort()
  }

  function emit(event: KernelFrameEvent): void {
    const session = sessions.get(event.filePath)
    if (!session) {
      return
    }
    if (event.frame.type === 'exit') {
      forget(event.filePath)
    } else if (event.frame.type === 'done') {
      session.execution = undefined
    }
    for (const listener of listeners) {
      listener(event)
    }
  }

  // Only a kernel start may open a socket. Never retry credentials on a timer.
  function openFrames() {
    const env = requireActiveEnvironment()
    if (!listeners.size || manuallyDisconnectedEnvironmentIds.has(env.id)) {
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
    const ready = new Promise<string | undefined>((resolve, reject) => {
      const timeout = setTimeout(close, 30_000)
      signal.addEventListener('abort', () => {
        clearTimeout(timeout)
        stream = undefined
        reject(new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE))
        for (const filePath of Array.from(sessions.keys())) {
          if (sessions.get(filePath)?.ready) {
            emit({ filePath, frame: { type: 'exit', detail: RUNTIME_CONNECTION_CHANGED_MESSAGE } })
          } else {
            forget(filePath)
          }
        }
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
                clearTimeout(timeout)
                resolve(
                  'streamId' in result && typeof result.streamId === 'string'
                    ? result.streamId
                    : undefined
                )
              } else if (
                result.kind === 'frame' &&
                'event' in result &&
                result.event &&
                typeof result.event === 'object'
              ) {
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: server emits KernelFrameEvent under { kind: 'frame', event }.
                const event = result.event as KernelFrameEvent
                const session = sessions.get(event.filePath)
                if (
                  session?.dispatched &&
                  session.kernelId === ('kernelId' in result ? result.kernelId : undefined) &&
                  (event.frame.type === 'exit' || session.execution?.dispatched)
                ) {
                  emit(event)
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
      request: Request,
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
    return { ready, assertCurrent, close, call }
  }

  async function execute(args: { filePath: string; code: string }): Promise<void> {
    const { filePath } = args
    const session = sessions.get(filePath)
    const frames = stream
    if (!session?.ready || !frames || session.execution) {
      throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
    }
    const request = newRequest()
    session.execution = request
    try {
      await frames.ready
      const beforeSend = () => {
        // The envelope checks again after the response, possibly after done pumped another cell.
        if (
          !request.dispatched &&
          (sessions.get(filePath) !== session || session.execution !== request)
        ) {
          throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
        }
        frames.assertCurrent()
      }
      beforeSend()
      const params = { ...args, kernelId: session.kernelId }
      await frames.call('notebook.execute', params, request, beforeSend)
    } catch (error) {
      if (session.execution === request && sessions.get(filePath) === session) {
        session.execution = undefined
        throw error
      }
    }
  }

  async function shutdownKernel({ filePath }: { filePath: string }): Promise<void> {
    const session = sessions.get(filePath)
    const frames = stream
    forget(filePath)
    if (session?.dispatched && frames) {
      const params = { filePath, kernelId: session.kernelId }
      await frames.call('notebook.shutdownKernel', params, newRequest(), frames.assertCurrent)
    }
  }

  return {
    listPythonEnvironments: (args) =>
      callRuntimeResult<PythonEnvironments>('notebook.listPythonEnvironments', args),
    describePython: (args) =>
      callRuntimeResult<PythonEnvironment | null>('notebook.describePython', args),
    startKernel: async (args) => {
      stream ??= openFrames()
      const frames = stream
      frames.assertCurrent()
      const { filePath } = args
      forget(filePath)
      const session: Session = { ...newRequest(), ready: false }
      sessions.set(filePath, session)
      const assertCurrent = () => {
        frames.assertCurrent()
        if (sessions.get(filePath) !== session) {
          throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
        }
      }
      try {
        const streamId = await frames.ready
        assertCurrent()
        session.kernelId = streamId ? `${streamId}:${++generation}` : undefined
        const params = { ...args, kernelId: session.kernelId }
        const result = await frames.call<KernelStartResult>(
          'notebook.startKernel',
          params,
          session,
          assertCurrent
        )
        assertCurrent()
        session.ready = result.status === 'ready'
        if (!session.ready) {
          forget(filePath)
        }
        return result
      } catch (error) {
        if (sessions.get(filePath) === session) {
          // A lost reply does not cancel the host start. Never target a legacy kernel by path alone.
          if (session.kernelId) {
            void shutdownKernel({ filePath }).catch(() => {})
          } else {
            forget(filePath)
          }
        }
        throw error
      }
    },
    installIpykernel: (args) =>
      callRuntimeResult<{ ok: boolean; detail: string }>('notebook.installIpykernel', args),
    createVenv: (args) => callRuntimeResult<CreateVenvResult>('notebook.createVenv', args),
    execute,
    interrupt: async ({ filePath }) => {
      const session = sessions.get(filePath)
      const request = session?.execution
      const frames = stream
      if (!session || !request || !frames) {
        return
      }
      if (!request.dispatched) {
        request.controller.abort()
        emit({ filePath, frame: { type: 'done', status: 'abort', execution_count: null } })
        return
      }
      await callRuntimeResult(
        'notebook.interrupt',
        { filePath, kernelId: session.kernelId },
        undefined,
        undefined,
        undefined,
        () => {
          frames.assertCurrent()
          if (sessions.get(filePath) !== session || session.execution !== request) {
            throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
          }
        }
      )
    },
    shutdownKernel,
    onKernelFrame: (callback) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
        if (!listeners.size) {
          stream?.close()
        }
      }
    }
  }
}
