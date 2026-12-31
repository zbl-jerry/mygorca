import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'
import {
  callRuntimeEnvelope,
  callRuntimeResult,
  resolveWebExecutionHost,
  assertEnvironmentPairing,
  withRuntimeWorktreeOwner
} from '../../runtime/client/web-runtime-calls'
import type {
  WebRuntimeEnvelopeCaller,
  WebRuntimeResultCaller
} from '../../runtime/client/web-runtime-calls'
import {
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

export async function listAllRuntimeDetectedWorktrees(
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<Worktree[]> {
  const hostId = toRuntimeExecutionHostId(expectedEnvironmentId)
  const environment = resolveWebExecutionHost(hostId)
  const revision = environment.pairingRevision ?? environment.createdAt
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    throw new Error('runtime_manually_disconnected')
  }
  const cached = webRuntimeState.cachedDetectedWorktrees.get(expectedEnvironmentId)
  if (useCache && cached && cached.revision === revision && Date.now() - cached.loadedAt < 5_000) {
    return cached.worktrees
  }
  const repos = (
    await callResult<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>(
      'repo.list',
      undefined,
      undefined,
      undefined,
      hostId
    )
  ).repos
  assertEnvironmentPairing(expectedEnvironmentId, revision)
  const detectedLists = await Promise.all(
    repos.map((repo) => callRuntimeDetectedWorktrees(repo.id, expectedEnvironmentId, callEnvelope))
  )
  const worktrees = detectedLists.flatMap((result) => result.worktrees)
  assertEnvironmentPairing(expectedEnvironmentId, revision)
  if (useCache) {
    webRuntimeState.cachedDetectedWorktrees.set(expectedEnvironmentId, {
      loadedAt: Date.now(),
      worktrees,
      revision
    })
  }
  return worktrees
}

export async function callRuntimeDetectedWorktrees(
  repoId: string,
  expectedEnvironmentId = requireActiveEnvironment().id,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope
): Promise<DetectedWorktreeListResult> {
  const hostId = toRuntimeExecutionHostId(expectedEnvironmentId)
  const response = await callEnvelope(
    'worktree.detectedList',
    { repo: repoId, acceptRepoCatalogKind: true },
    15_000,
    undefined,
    hostId
  )
  if (response.ok) {
    return {
      ...response.result,
      worktrees: response.result.worktrees.map((worktree) =>
        withRuntimeWorktreeOwner(worktree, hostId)
      )
    }
  }
  throw new Error(response.error.message)
}

export function isMissingPathError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return /\bENOENT\b|not found|no such file/i.test(error.message)
}

export async function resolveRuntimeWorktreeByPath(
  worktreePath: string,
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useDetectedWorktreeCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<Worktree> {
  // Why: hidden-but-open worktrees must still resolve, but `worktree.list` is sidebar-visible only — resolve via detected rows.
  const worktrees = await listAllRuntimeDetectedWorktrees(
    callResult,
    callEnvelope,
    useDetectedWorktreeCache,
    expectedEnvironmentId
  )
  const match = worktrees
    .map((worktree) => ({
      worktree,
      relativePath: relativePathInsideRoot(worktree.path, worktreePath)
    }))
    .filter((entry) => entry.relativePath !== null)
    .sort((a, b) => b.worktree.path.length - a.worktree.path.length)[0]
  if (!match) {
    throw new Error(`No runtime worktree owns ${worktreePath}`)
  }
  return match.worktree
}

export async function resolveRuntimeFilePath(
  filePath: string,
  preferredWorktreePath?: string,
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useDetectedWorktreeCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<{ worktree: Worktree; relativePath: string }> {
  const worktree = preferredWorktreePath
    ? await resolveRuntimeWorktreeByPath(
        preferredWorktreePath,
        callResult,
        callEnvelope,
        useDetectedWorktreeCache,
        expectedEnvironmentId
      )
    : await resolveRuntimeWorktreeByPath(
        filePath,
        callResult,
        callEnvelope,
        useDetectedWorktreeCache,
        expectedEnvironmentId
      )
  const relativePath = relativePathInsideRoot(worktree.path, filePath)
  if (relativePath === null) {
    throw new Error(`File is outside runtime worktree: ${filePath}`)
  }
  return { worktree, relativePath }
}
