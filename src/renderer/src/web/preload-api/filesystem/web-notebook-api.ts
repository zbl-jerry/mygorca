import type { FilesystemApi } from '../../../../../preload/api/filesystem/filesystem-api'
import type {
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment,
  PythonEnvironments
} from '../../../../../shared/editor/notebooks/notebook-kernel-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../runtime/client/web-runtime-request-registry'
import {
  openNotebookFrameStream,
  type NotebookFrameStream,
  type NotebookRequest,
  type NotebookSession
} from './web-notebook-frame-stream'

export function createWebNotebookApi(): FilesystemApi['notebook'] {
  const listeners = new Set<(event: KernelFrameEvent) => void>()
  const newRequest = (): NotebookRequest => ({
    controller: new AbortController(),
    dispatched: false
  })
  const sessions = new Map<string, NotebookSession>()
  const sessionsByWireId = new Map<string, NotebookSession>()
  let generation = 0
  let stream: NotebookFrameStream | undefined

  function forget(kernelId: string): void {
    const session = sessions.get(kernelId)
    sessions.delete(kernelId)
    if (session?.wireId) {
      sessionsByWireId.delete(session.wireId)
    }
    session?.controller.abort()
    session?.execution?.controller.abort()
  }

  function closeIdleStream(candidate = stream): void {
    if (sessions.size === 0 && candidate && stream === candidate) {
      candidate.close()
    }
  }

  function dropFailedSession(kernelId: string, session: NotebookSession): void {
    if (session.wireId) {
      void shutdownKernel({ kernelId }).catch(() => {})
    } else {
      forget(kernelId)
      closeIdleStream()
    }
  }

  function emit(event: KernelFrameEvent): void {
    const session = sessions.get(event.kernelId)
    if (!session) {
      return
    }
    if (event.frame.type === 'exit') {
      forget(event.kernelId)
    } else if (event.frame.type === 'done') {
      session.execution = undefined
    }
    for (const listener of listeners) {
      listener(event)
    }
    if (event.frame.type === 'exit') {
      closeIdleStream()
    }
  }

  function openFrames(): NotebookFrameStream {
    return openNotebookFrameStream({
      hasListeners: () => listeners.size > 0,
      getSession: (wireId) => sessionsByWireId.get(wireId),
      onAbort: (controller) => {
        if (stream?.controller !== controller) {
          return
        }
        stream = undefined
        for (const kernelId of Array.from(sessions.keys())) {
          if (sessions.get(kernelId)?.ready) {
            emit({ kernelId, frame: { type: 'exit', detail: RUNTIME_CONNECTION_CHANGED_MESSAGE } })
          } else {
            forget(kernelId)
          }
        }
      },
      onFrame: emit
    })
  }

  async function execute(args: { kernelId: string; code: string }): Promise<void> {
    const { kernelId } = args
    const session = sessions.get(kernelId)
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
          (sessions.get(kernelId) !== session || session.execution !== request)
        ) {
          throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
        }
        frames.assertCurrent()
      }
      beforeSend()
      const params = { filePath: session.filePath, code: args.code, kernelId: session.wireId }
      await frames.call('notebook.execute', params, request, beforeSend)
    } catch (error) {
      if (session.execution === request && sessions.get(kernelId) === session) {
        session.execution = undefined
        dropFailedSession(kernelId, session)
        throw error
      }
    }
  }

  async function shutdownKernel({ kernelId }: { kernelId: string }): Promise<void> {
    const session = sessions.get(kernelId)
    const frames = stream
    forget(kernelId)
    try {
      if (session?.dispatched && frames) {
        const params = { filePath: session.filePath, kernelId: session.wireId }
        await frames.call('notebook.shutdownKernel', params, newRequest(), frames.assertCurrent)
      }
    } finally {
      closeIdleStream(frames)
    }
  }

  async function startKernel(args: Parameters<FilesystemApi['notebook']['startKernel']>[0]) {
    if (stream && !stream.isCurrent()) {
      stream.close()
      stream = undefined
    }
    stream ??= openFrames()
    const frames = stream
    frames.assertCurrent()
    const { kernelId } = args
    if (sessions.get(kernelId)?.dispatched) {
      void shutdownKernel({ kernelId }).catch(() => {})
    } else {
      forget(kernelId)
    }
    const session: NotebookSession = {
      ...newRequest(),
      kernelId,
      filePath: args.filePath,
      ready: false
    }
    sessions.set(kernelId, session)
    const assertCurrent = () => {
      frames.assertCurrent()
      if (sessions.get(kernelId) !== session) {
        throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
      }
    }
    try {
      const streamId = await frames.ready
      assertCurrent()
      // Renderer bindings survive restarts and renames; wire IDs belong to one start only.
      session.wireId = `${streamId}:${++generation}`
      sessionsByWireId.set(session.wireId, session)
      const result = await frames.call<KernelStartResult>(
        'notebook.startKernel',
        { ...args, kernelId: session.wireId },
        session,
        assertCurrent
      )
      assertCurrent()
      session.ready = result.status === 'ready'
      if (!session.ready) {
        forget(kernelId)
        closeIdleStream(frames)
      }
      return result
    } catch (error) {
      if (sessions.get(kernelId) === session) {
        // A lost reply does not cancel the host start. Never target a legacy kernel by path alone.
        dropFailedSession(kernelId, session)
      }
      throw error
    }
  }

  return {
    listPythonEnvironments: (args) =>
      callRuntimeResult<PythonEnvironments>('notebook.listPythonEnvironments', args),
    describePython: (args) =>
      callRuntimeResult<PythonEnvironment | null>('notebook.describePython', args),
    startKernel,
    installIpykernel: (args) =>
      callRuntimeResult<{ ok: boolean; detail: string }>('notebook.installIpykernel', args),
    createVenv: (args) => callRuntimeResult<CreateVenvResult>('notebook.createVenv', args),
    execute,
    interrupt: async ({ kernelId }) => {
      const session = sessions.get(kernelId)
      const request = session?.execution
      const frames = stream
      if (!session || !request || !frames) {
        return
      }
      if (!request.dispatched) {
        request.controller.abort()
        emit({ kernelId, frame: { type: 'done', status: 'abort', execution_count: null } })
        return
      }
      const assertActive = () => {
        frames.assertCurrent()
        if (sessions.get(kernelId) !== session || session.execution !== request) {
          throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
        }
      }
      await frames.call(
        'notebook.interrupt',
        { filePath: session.filePath, kernelId: session.wireId },
        newRequest(),
        assertActive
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
