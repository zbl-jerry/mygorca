import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  KernelFrame,
  KernelFrameEvent
} from '../../../../../shared/editor/notebooks/notebook-kernel-types'
import { notebookVenvParent } from '../../../../../shared/editor/notebooks/notebook-venv-location'
import {
  NotebookCreateVenvParam,
  NotebookDescribePythonParam,
  NotebookExecuteParam,
  NotebookFilePathParam,
  NotebookInstallIpykernelParam,
  NotebookListEnvsParam,
  NotebookStartKernelParam
} from '../../../../../shared/rpc-contract/notebook/notebook-params'
import {
  startNotebookKernelInline,
  type NotebookKernel
} from '../../../../notebook/notebook-kernel-core'
import {
  createNotebookVenv,
  describePython,
  installIpykernel,
  listPythonEnvironments
} from '../../../../notebook/python-environments'
import { trackRunningNotebookKernel } from '../../../../notebook/running-notebook-kernels'
import {
  defineMethod,
  defineStreamingMethod,
  InvalidArgumentError,
  type RpcContext
} from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

type FrameStream = {
  owner: string
  send: (event: KernelFrameEvent, kernelId?: string) => void
}
type KernelOwner = {
  owner: string
  kernelId?: string
  legacyConnectionId?: string
  stream?: FrameStream
}
const activeKernels = new Map<string, KernelOwner & { kernel: NotebookKernel }>()
const pendingStarts = new Map<string, KernelOwner>()
const streams = new Map<string, FrameStream>()

function callerKey({ caller }: RpcContext): string {
  return caller?.kind === 'paired-device' ? `device:${caller.deviceId}` : 'desktop'
}

function owns(entry: KernelOwner | undefined, context: RpcContext, kernelId?: string): boolean {
  return (
    entry?.owner === callerKey(context) &&
    entry.kernelId === kernelId &&
    (kernelId !== undefined || entry.legacyConnectionId === context.connectionId)
  )
}

function resolveStream(owner: string, kernelId?: string): FrameStream | undefined {
  if (kernelId) {
    const stream = streams.get(kernelId.split(':')[0])
    if (stream?.owner !== owner) {
      throw new InvalidArgumentError('Notebook frame subscription is no longer active.')
    }
    return stream
  }
  // A legacy start has no token. Never guess between windows using the same pairing.
  const matches = [...streams.values()].filter((stream) => stream.owner === owner)
  if (matches.length === 0) {
    throw new InvalidArgumentError('Notebook frame subscription is no longer active.')
  }
  if (matches.length > 1) {
    throw new InvalidArgumentError('Ambiguous notebook frame subscription.')
  }
  return matches[0]
}

function assertNotebookPerson(context: RpcContext): void {
  if (context.plugin || !isPersonCaller(context)) {
    throw new InvalidArgumentError('Only a person can manage notebook kernels.')
  }
}

async function assertExistingRegularFile(filePath: string): Promise<string> {
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) {
    throw new InvalidArgumentError('Notebook file not found.')
  }
  return realpath(filePath)
}

export const NOTEBOOK_METHODS = [
  defineMethod({
    name: 'notebook.listPythonEnvironments',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookListEnvsParam,
    handler: async (params, context) => {
      assertNotebookPerson(context)
      await assertExistingRegularFile(params.filePath)
      return listPythonEnvironments(params.filePath, params.rootPath, {
        runWorkspaceInterpreters: params.runWorkspaceInterpreters
      })
    }
  }),
  defineMethod({
    name: 'notebook.describePython',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookDescribePythonParam,
    handler: async (params, context) => {
      assertNotebookPerson(context)
      return describePython(params.path)
    }
  }),
  defineMethod({
    name: 'notebook.startKernel',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookStartKernelParam,
    handler: async (params, context) => {
      assertNotebookPerson(context)
      const { filePath, kernelId } = params
      const owner = callerKey(context)
      const stream = resolveStream(owner, kernelId)
      const entry = {
        owner,
        kernelId,
        stream,
        legacyConnectionId: kernelId ? undefined : context.connectionId
      }
      pendingStarts.set(filePath, entry)
      let cwd: string
      try {
        cwd = dirname(await assertExistingRegularFile(filePath))
        if (pendingStarts.get(filePath) !== entry) {
          throw new InvalidArgumentError('Notebook start was cancelled.')
        }
      } finally {
        if (pendingStarts.get(filePath) === entry) {
          pendingStarts.delete(filePath)
        }
      }
      const previous = activeKernels.get(filePath)
      if (previous) {
        activeKernels.delete(filePath)
        previous.kernel.shutdown()
        if (!owns(previous, context, kernelId)) {
          previous.stream?.send(
            { filePath, frame: { type: 'exit', detail: 'Kernel replaced.' } },
            previous.kernelId
          )
        }
      }
      const onFrame = (frame: KernelFrame): void => {
        if (activeKernels.get(filePath)?.kernel === kernel) {
          stream?.send({ filePath, frame }, kernelId)
        }
      }
      const { kernel, ready, exited } = startNotebookKernelInline({
        python: params.python,
        cwd,
        onFrame
      })
      activeKernels.set(filePath, { ...entry, kernel })
      trackRunningNotebookKernel({
        cwd,
        python: params.python,
        exited,
        shutdown: () => {
          if (activeKernels.get(filePath)?.kernel === kernel) {
            kernel.shutdown()
            onFrame({ type: 'exit', detail: '' })
            activeKernels.delete(filePath)
          }
        }
      })
      void exited.then(() => {
        if (activeKernels.get(filePath)?.kernel === kernel) {
          activeKernels.delete(params.filePath)
        }
      })
      return ready
    }
  }),
  defineMethod({
    name: 'notebook.installIpykernel',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookInstallIpykernelParam,
    handler: async (params, context) => {
      assertNotebookPerson(context)
      return installIpykernel(params.python)
    }
  }),
  defineMethod({
    name: 'notebook.createVenv',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookCreateVenvParam,
    handler: async (params, context) => {
      assertNotebookPerson(context)
      await assertExistingRegularFile(params.filePath)
      return createNotebookVenv(params.python, notebookVenvParent(params.filePath, params.rootPath))
    }
  }),
  defineMethod({
    name: 'notebook.execute',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookExecuteParam,
    handler: (params, context) => {
      assertNotebookPerson(context)
      const entry = activeKernels.get(params.filePath)
      if (!entry || !owns(entry, context, params.kernelId)) {
        throw new InvalidArgumentError(
          'Notebook kernel is no longer running. Restart it before executing a cell.'
        )
      }
      entry.kernel.execute(params.code)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'notebook.interrupt',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookFilePathParam,
    handler: (params, context) => {
      assertNotebookPerson(context)
      const entry = activeKernels.get(params.filePath)
      if (entry && owns(entry, context, params.kernelId)) {
        entry.kernel.interrupt()
      }
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'notebook.shutdownKernel',
    permission: 'workspace',
    share: 'not-shared',
    params: NotebookFilePathParam,
    handler: (params, context) => {
      assertNotebookPerson(context)
      const entry = activeKernels.get(params.filePath)
      if (owns(pendingStarts.get(params.filePath), context, params.kernelId)) {
        pendingStarts.delete(params.filePath)
      }
      if (entry && owns(entry, context, params.kernelId)) {
        activeKernels.delete(params.filePath)
        entry.kernel.shutdown()
      }
      return { ok: true as const }
    }
  }),
  defineStreamingMethod({
    name: 'notebook.subscribeFrames',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, context, emit) => {
      assertNotebookPerson(context)
      return new Promise<void>((resolve) => {
        const streamId = randomUUID()
        const stream: FrameStream = {
          owner: callerKey(context),
          send: (event, kernelId) => emit({ kind: 'frame', event, kernelId })
        }
        streams.set(streamId, stream)
        const subscriptionId = `notebook-frames-${streamId}`
        const cleanup = (): void => {
          if (!streams.delete(streamId)) {
            return
          }
          for (const [path, entry] of pendingStarts) {
            if (entry.stream === stream) {
              pendingStarts.delete(path)
            }
          }
          for (const [path, entry] of activeKernels) {
            if (entry.stream === stream) {
              activeKernels.delete(path)
              entry.kernel.shutdown()
            }
          }
          context.signal?.removeEventListener('abort', abort)
          resolve()
        }
        const abort = () => {
          context.runtime.cleanupSubscription(subscriptionId)
          cleanup()
        }
        context.runtime.registerSubscriptionCleanup(subscriptionId, cleanup, context.connectionId)
        if (context.signal?.aborted) {
          return abort()
        }
        context.signal?.addEventListener('abort', abort, { once: true })
        emit({ kind: 'ready', streamId })
      })
    }
  })
]
