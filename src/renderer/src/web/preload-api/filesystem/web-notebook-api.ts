import type { FilesystemApi } from '../../../../../preload/api/filesystem/filesystem-api'
import type {
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment,
  PythonEnvironments
} from '../../../../../shared/editor/notebooks/notebook-kernel-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'

export function createWebNotebookApi(): FilesystemApi['notebook'] {
  return {
    listPythonEnvironments: (args) =>
      callRuntimeResult<PythonEnvironments>('notebook.listPythonEnvironments', args),
    describePython: (args) =>
      callRuntimeResult<PythonEnvironment | null>('notebook.describePython', args),
    startKernel: (args) => callRuntimeResult<KernelStartResult>('notebook.startKernel', args),
    installIpykernel: (args) =>
      callRuntimeResult<{ ok: boolean; detail: string }>('notebook.installIpykernel', args),
    createVenv: (args) => callRuntimeResult<CreateVenvResult>('notebook.createVenv', args),
    execute: async (args) => {
      await callRuntimeResult('notebook.execute', args)
    },
    interrupt: async (args) => {
      await callRuntimeResult('notebook.interrupt', args)
    },
    shutdownKernel: async (args) => {
      await callRuntimeResult('notebook.shutdownKernel', args)
    },
    onKernelFrame: (callback) => {
      let disposed = false
      let unsubscribe: (() => void) | null = null
      const controller = new AbortController()
      const env = requireActiveEnvironmentOrNull()
      if (!env) {
        return () => {}
      }
      let client: ReturnType<typeof getClientForEnvironment>
      try {
        client = getClientForEnvironment(env)
      } catch {
        return () => {}
      }
      void client
        .subscribe(
          'notebook.subscribeFrames',
          null,
          {
            onResponse: (response) => {
              if (
                !disposed &&
                response.ok &&
                response.result &&
                typeof response.result === 'object' &&
                'kind' in response.result &&
                response.result.kind === 'frame' &&
                'event' in response.result &&
                response.result.event &&
                typeof response.result.event === 'object'
              ) {
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: server emits KernelFrameEvent under { kind: 'frame', event }.
                callback(response.result.event as KernelFrameEvent)
              }
            }
          },
          { signal: controller.signal }
        )
        .then((sub) => {
          if (disposed) {
            sub.unsubscribe()
          } else {
            unsubscribe = () => sub.unsubscribe()
          }
        })
        .catch(() => {})
      return () => {
        disposed = true
        controller.abort()
        unsubscribe?.()
      }
    }
  }
}
