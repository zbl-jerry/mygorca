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
  let generation = 0
  let stream: NotebookFrameStream | undefined

  function forget(filePath: string): void {
    const session = sessions.get(filePath)
    sessions.delete(filePath)
    session?.controller.abort()
    session?.execution?.controller.abort()
  }

  function closeIdleStream(candidate = stream): void {
    if (sessions.size === 0 && candidate && stream === candidate) {
      candidate.close()
    }
  }

  function dropFailedSession(filePath: string, session: NotebookSession): void {
    if (session.kernelId) {
      void shutdownKernel({ filePath }).catch(() => {})
    } else {
      forget(filePath)
      closeIdleStream()
    }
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
    if (event.frame.type === 'exit') {
      closeIdleStream()
    }
  }

  function openFrames(): NotebookFrameStream {
    return openNotebookFrameStream({
      hasListeners: () => listeners.size > 0,
      getSession: (filePath) => sessions.get(filePath),
      onAbort: (controller) => {
        if (stream?.controller === controller) {
          stream = undefined
        }
        for (const filePath of Array.from(sessions.keys())) {
          if (sessions.get(filePath)?.ready) {
            emit({ filePath, frame: { type: 'exit', detail: RUNTIME_CONNECTION_CHANGED_MESSAGE } })
          } else {
            forget(filePath)
          }
        }
      },
      onFrame: emit
    })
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
        dropFailedSession(filePath, session)
        throw error
      }
    }
  }

  async function shutdownKernel({ filePath }: { filePath: string }): Promise<void> {
    const session = sessions.get(filePath)
    const frames = stream
    forget(filePath)
    try {
      if (session?.dispatched && frames) {
        const params = { filePath, kernelId: session.kernelId }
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
    const { filePath } = args
    forget(filePath)
    const session: NotebookSession = { ...newRequest(), ready: false }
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
      const result = await frames.call<KernelStartResult>(
        'notebook.startKernel',
        { ...args, kernelId: session.kernelId },
        session,
        assertCurrent
      )
      assertCurrent()
      session.ready = result.status === 'ready'
      if (!session.ready) {
        forget(filePath)
        closeIdleStream(frames)
      }
      return result
    } catch (error) {
      if (sessions.get(filePath) === session) {
        // A lost reply does not cancel the host start. Never target a legacy kernel by path alone.
        dropFailedSession(filePath, session)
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
      const assertActive = () => {
        frames.assertCurrent()
        if (sessions.get(filePath) !== session || session.execution !== request) {
          throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
        }
      }
      await callRuntimeResult(
        'notebook.interrupt',
        { filePath, kernelId: session.kernelId },
        undefined,
        undefined,
        undefined,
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
