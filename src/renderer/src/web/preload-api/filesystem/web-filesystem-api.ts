import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callAbortableRuntimeEnvironment } from '../../../runtime/rpc/calls/abortable-runtime-environment-call'
import { TEXT_SEARCH_REPLY_TIMEOUT_MS } from '@/runtime/files/search/runtime-file-search-client'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { PreloadApi } from '../../../../../preload/api-types'
import type { SearchResult } from '#shared/file-search/code-search-types'
import { assertFileMutationOwnershipCapability } from '#shared/file-write/file-mutation-ownership'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createWebFileMutationMethods, type WebFileMethods } from './web-file-mutation-methods'
import { createWebRuntimeFilePreviewGrant } from './web-media-preview-grant'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../runtime/client/web-runtime-request-registry'
import { resolveWebExecutionHost } from '../../runtime/client/web-runtime-calls'
import type {
  WebRuntimeEnvelopeCaller,
  WebRuntimeResultCaller
} from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  runtimeCallQueuePool,
  updateEnvironmentFromResponse
} from '../../runtime/client/web-runtime-session'
import {
  isMissingPathError,
  resolveRuntimeFilePath
} from '../workspaces/web-runtime-worktree-catalog'
import { noopUnsubscribe } from '../web-storage'
import {
  abortWebAgentSessionAttachmentUpload,
  onWebAgentSessionAttachmentUploadProgress,
  uploadBrowserFilesToWebAgentSessionAttachments
} from '../agents/web-agent-session-attachment-upload'

async function resolveRead(path: string, host?: ExecutionHostId) {
  const session = captureWebFileMutationSession(host, true)
  return { file: await session.resolveFilePath(path), callRuntimeResult: session.callRuntimeResult }
}

type RoutedFileMethods = WebFileMethods<
  | 'readFileChunk'
  | 'readDir'
  | 'readFile'
  | 'stat'
  | 'pathExists'
  | 'listFiles'
  | 'listMarkdownDocuments'
  | 'search'
  | 'cancelSearch'
> &
  ReturnType<typeof createWebFileMutationMethods>
export function createFileApi(): Omit<NonNullable<PreloadApi['fs']>, keyof RoutedFileMethods> &
  RoutedFileMethods {
  const searches = new Map<string, AbortController>()
  const grantRuntimeFilePreview = createWebRuntimeFilePreviewGrant()
  return {
    prepareDroppedPaths: async () => {
      throw new Error('Preparing dropped file paths is not supported in the web client')
    },
    storeLocalChatImage: async () => {
      throw new Error('Local image paths are not supported in the web client')
    },
    // Browser files have no local path to convert; they attach as they are.
    saveConvertedImage: async () => {
      throw new Error('Converted images are not saved in the web client')
    },
    discardConvertedImages: async () => {},
    readFileChunk: async ({ executionHost, filePath, offset, length }) => {
      const { file, callRuntimeResult } = await resolveRead(filePath, executionHost)
      return callRuntimeResult('files.readChunk', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        relativePath: file.relativePath,
        offset,
        length
      })
    },
    readDir: async ({ executionHost, dirPath }) => {
      const { file, callRuntimeResult } = await resolveRead(dirPath, executionHost)
      return callRuntimeResult<Extract<RpcResultByMethod['files.readDir'], DirEntry[]>>(
        'files.readDir',
        {
          worktree: toRuntimeWorktreeSelector(file.worktree.id),
          relativePath: file.relativePath
        }
      )
    },
    grantRuntimeFilePreview,
    // Never minted here, so no viewer asks.
    readPreviewRange: async () => {
      throw new Error('Preview ranges are not available in the web client')
    },
    forgetPreviewRevision: async () => {},
    readFile: async ({ executionHost, filePath }) => {
      const { file, callRuntimeResult } = await resolveRead(filePath, executionHost)
      return callRuntimeResult('files.readPreview', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        relativePath: file.relativePath
      })
    },
    readLocalLogTail: async () => {
      throw new Error('Local log tailing is unavailable in paired web clients.')
    },
    startLocalLogTail: async () => {
      throw new Error('Local log tailing is unavailable in paired web clients.')
    },
    stopLocalLogTail: async () => {},
    onLocalLogTailChanged: () => noopUnsubscribe,
    downloadFile: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    saveDownloadedFile: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    startDownloadedFile: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    appendDownloadedFileChunk: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    finishDownloadedFile: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    cancelDownloadedFile: async () => {
      throw new Error('Remote file download is unavailable in paired web clients.')
    },
    listMarkdownDocuments: async ({ executionHost, rootPath }) => {
      const { file, callRuntimeResult } = await resolveRead(rootPath, executionHost)
      return callRuntimeResult('files.listMarkdownDocuments', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id)
      })
    },
    ...createWebFileMutationMethods({
      captureSession: captureWebFileMutationSession
    }),
    stat: async ({ executionHost, filePath }) => {
      const { file, callRuntimeResult } = await resolveRead(filePath, executionHost)
      return callRuntimeResult('files.stat', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        relativePath: file.relativePath
      })
    },
    pathExists: async ({ executionHost, filePath }) => {
      try {
        const { file, callRuntimeResult } = await resolveRead(filePath, executionHost)
        await callRuntimeResult('files.stat', {
          worktree: toRuntimeWorktreeSelector(file.worktree.id),
          relativePath: file.relativePath
        })
        return true
      } catch (error) {
        if (isMissingPathError(error)) {
          return false
        }
        throw error
      }
    },
    listFiles: async ({ executionHost, rootPath, excludePaths }) => {
      const { file, callRuntimeResult } = await resolveRead(rootPath, executionHost)
      return callRuntimeResult('files.listAll', {
        worktree: toRuntimeWorktreeSelector(file.worktree.id),
        excludePaths
      })
    },
    cancelListFiles: async () => {
      // Runtime RPC owns its timeout; no host-side search cancellation exists here.
    },
    cancelSearch: async ({ executionHost, requestToken }) => {
      searches.get(`${resolveWebExecutionHost(executionHost).id}\0${requestToken}`)?.abort()
    },
    search: async (args) => {
      const session = captureWebFileMutationSession(args.executionHost, true)
      const searchKey = `${session.environmentId}\0${args.requestToken}`
      const controller = new AbortController()
      if (args.requestToken) {
        searches.get(searchKey)?.abort()
        searches.set(searchKey, controller)
      }
      try {
        const file = await session.resolveFilePath(args.rootPath)
        const response = await callAbortableRuntimeEnvironment(
          session.environmentId,
          'files.search',
          {
            worktree: toRuntimeWorktreeSelector(file.worktree.id),
            query: args.query,
            caseSensitive: args.caseSensitive,
            wholeWord: args.wholeWord,
            useRegex: args.useRegex,
            includePattern: args.includePattern,
            excludePattern: args.excludePattern,
            includeSkipsIgnored: args.includeSkipsIgnored,
            maxResults: args.maxResults
          },
          TEXT_SEARCH_REPLY_TIMEOUT_MS,
          controller.signal
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: files.search publishes the same SearchResult contract as the native bridge.
        return unwrapRuntimeRpcResult(response as RuntimeRpcResponse<SearchResult>)
      } finally {
        if (args.requestToken && searches.get(searchKey) === controller) {
          searches.delete(searchKey)
        }
      }
    },
    importExternalPaths: async () => ({ results: [] }),
    stageExternalPathsForRuntimeUpload: async () => ({ sources: [] }),
    // Why: the web client has no local filesystem to stream from, so staging
    // never yields a source for this to upload.
    uploadExternalFileToRuntime: async () => {
      throw new Error('Uploading local files is not supported in the web client')
    },
    resolveDroppedPathsForAgent: async () => ({ resolvedPaths: [], skipped: [], failed: [] }),
    uploadPathsToAgentSessionAttachments: uploadBrowserFilesToWebAgentSessionAttachments,
    abortAgentSessionAttachmentUpload: abortWebAgentSessionAttachmentUpload,
    onAgentSessionAttachmentUploadProgress: onWebAgentSessionAttachmentUploadProgress,
    // Why: the paired web client watches nothing, so there is no symlinked folder to add a watch for.
    canWatchLinkedFolder: () => Promise.resolve(false),
    findSymlinkBelowRoot: () => Promise.resolve(null),
    resolveSymlinkedFiles: ({ filePaths }) => Promise.resolve(filePaths.map(() => null)),
    watchWorktree: () => Promise.resolve(undefined),
    unwatchWorktree: () => Promise.resolve(undefined),
    onFsChanged: () => noopUnsubscribe,
    watchFile: () => Promise.resolve({ status: 'unsupported' }),
    unwatchFile: () => Promise.resolve(),
    onFileChanged: () => noopUnsubscribe,
    onWatchPaused: () => noopUnsubscribe
  }
}

export function captureWebFileMutationSession(
  executionHost?: ExecutionHostId,
  useCache = false
): {
  environmentId: string
  resolveFilePath: (filePath: string) => Promise<Awaited<ReturnType<typeof resolveRuntimeFilePath>>>
  assertMutationSupported: (options: { pinConnection: boolean }) => Promise<readonly string[]>
  callRuntimeResult: WebRuntimeResultCaller
  getSshState: (targetId: string) => Promise<SshConnectionState | null>
} {
  const environment = resolveWebExecutionHost(executionHost)
  const client = getClientForEnvironment(environment)
  const assertCurrent = (): void => {
    if (getClientForEnvironment(environment) !== client) {
      throw new Error('Runtime pairing changed; refresh and try again')
    }
  }
  let pin: { expectedConnectionEpoch: number; expectedRuntimeId: string } | undefined
  const callBoundRuntimeEnvelope: WebRuntimeEnvelopeCaller = async <TResult>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<RuntimeRpcResponse<TResult>> => {
    assertCurrent()
    const response = await runtimeCallQueuePool.enqueue(environment.id, method, () => {
      assertCurrent()
      return client.call(method, params, { timeoutMs, ...pin })
    })
    assertCurrent()
    updateEnvironmentFromResponse(environment, response)
    return response as RuntimeRpcResponse<TResult>
  }
  const callBoundRuntimeResult: WebRuntimeResultCaller = async <TResult>(
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> => {
    return unwrapRuntimeRpcResult(
      await callBoundRuntimeEnvelope<TResult>(method, params, timeoutMs)
    )
  }
  return {
    environmentId: environment.id,
    resolveFilePath: (filePath) =>
      resolveRuntimeFilePath(
        filePath,
        undefined,
        callBoundRuntimeResult,
        callBoundRuntimeEnvelope,
        useCache,
        environment.id
      ),
    assertMutationSupported: async ({ pinConnection }) => {
      const epochBeforeProbe = client.connectionEpoch
      const probe = await callBoundRuntimeEnvelope('status.get', undefined, 15000)
      const status = unwrapRuntimeRpcResult(probe)
      assertFileMutationOwnershipCapability(status)
      if (!pinConnection && !environment.id.startsWith('mygorca-')) {
        return status.capabilities ?? []
      }
      // Why: the same client reconnects internally; a guarded write must reach the runtime that answered.
      const id = probe._meta?.runtimeId
      if (!id || id !== status.runtimeId || client.connectionEpoch !== epochBeforeProbe) {
        throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
      }
      pin = { expectedConnectionEpoch: epochBeforeProbe, expectedRuntimeId: id }
      return status.capabilities ?? []
    },
    callRuntimeResult: callBoundRuntimeResult,
    getSshState: async (targetId) =>
      (
        await callBoundRuntimeResult('ssh.getState', {
          targetId
        })
      ).state
  }
}
