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

const activeKernels = new Map<string, NotebookKernel>()
const frameListeners = new Set<(event: KernelFrameEvent) => void>()
let notebookFrameSubscriptionSeq = 0

function emitKernelFrame(event: KernelFrameEvent): void {
  for (const listener of frameListeners) {
    listener(event)
  }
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
      const cwd = dirname(await assertExistingRegularFile(params.filePath))
      activeKernels.get(params.filePath)?.shutdown()
      const sendFrame = (frame: KernelFrame): void => {
        emitKernelFrame({ filePath: params.filePath, frame })
      }
      const { kernel, ready, exited } = startNotebookKernelInline({
        python: params.python,
        cwd,
        onFrame: sendFrame
      })
      activeKernels.set(params.filePath, kernel)
      trackRunningNotebookKernel({
        cwd,
        python: params.python,
        exited,
        shutdown: () => {
          kernel.shutdown()
          if (activeKernels.get(params.filePath) === kernel) {
            sendFrame({ type: 'exit', detail: '' })
          }
        }
      })
      void exited.then(() => {
        if (activeKernels.get(params.filePath) === kernel) {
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
      activeKernels.get(params.filePath)?.execute(params.code)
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
      activeKernels.get(params.filePath)?.interrupt()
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
      activeKernels.get(params.filePath)?.shutdown()
      activeKernels.delete(params.filePath)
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
        let cleaned = false
        const onFrame = (event: KernelFrameEvent): void => {
          emit({ kind: 'frame', event })
        }
        frameListeners.add(onFrame)
        const subscriptionId = `notebook-frames-${context.connectionId ?? 'inproc'}-${++notebookFrameSubscriptionSeq}`
        const cleanup = (): void => {
          if (cleaned) {
            return
          }
          cleaned = true
          frameListeners.delete(onFrame)
          context.signal?.removeEventListener('abort', cleanup)
          resolve()
        }
        context.runtime.registerSubscriptionCleanup(subscriptionId, cleanup, context.connectionId)
        if (context.signal?.aborted) {
          context.runtime.cleanupSubscription(subscriptionId)
          cleanup()
          return
        }
        context.signal?.addEventListener(
          'abort',
          () => {
            context.runtime.cleanupSubscription(subscriptionId)
            cleanup()
          },
          { once: true }
        )
        emit({ kind: 'ready' })
      })
    }
  })
]
