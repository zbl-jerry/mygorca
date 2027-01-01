import { createSessionSearchClient } from '../../../../../shared/ai-vault/search/ai-vault-search-client'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  AI_VAULT_COPY_COMMAND_TIMEOUT_MS,
  runtimeAiVaultResumeParams,
  type AiVaultPrepareSessionResumeRequest
} from '../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AiVaultDeleteSessionArgs } from '../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS,
  readAiVaultSessionHandoffResult,
  type AiVaultSessionHandoffArgs
} from '../../../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import type { AiVaultSessionTitlesArgs } from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { isMethodUnknown } from '../../../../../shared/older-versions/hosts-before'
import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

import {
  assertEnvironmentPairing,
  resolveWebExecutionHost,
  callEnvironmentEnvelope,
  callRuntimeResult
} from '../../runtime/client/web-runtime-calls'
import {
  readRuntimeAiVaultDeleteSessionResponse,
  runtimeAiVaultDeleteSessionParams
} from '../../../../../shared/ai-vault/contracts/ai-vault-runtime-session-delete'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../../runtime/rpc/calls/runtime-rpc-result'
import { relays } from '../../runtime/client/web-runtime-relays'
import {
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult
} from '#shared/ai-vault/scanning/ai-vault-session-depth'
import { noopUnsubscribe } from '../web-storage'
import { translate } from '@/i18n/i18n'

export function createWebAiVaultApi(): NonNullable<Partial<PreloadApi>['aiVault']> {
  const search = (host: ExecutionHostId) =>
    createSessionSearchClient(
      (method, params) => callRuntimeResult(method, params, undefined, undefined, host),
      'relay'
    )
  return {
    searchSessions: async (request, scope) => {
      if (
        scope === 'all' ||
        (scope !== undefined && scope !== 'local' && !isRuntimeTarget(scope)) ||
        ((request.within || request.filters?.scopePaths?.length || request.namedSessions?.length) &&
          !isRuntimeTarget(scope))
      ) {
        return { kind: 'unavailable', reason: 'no-service' }
      }
      const executionHostId = toRuntimeExecutionHostId(resolveWebExecutionHost(scope).id)
      const result = await search(executionHostId).searchSessions(request)
      return result.kind === 'results'
        ? { ...result, hits: result.hits.map((hit) => ({ ...hit, executionHostId })) }
        : result
    },
    searchStatus: async (scope) =>
      search(toRuntimeExecutionHostId(resolveWebExecutionHost(scope).id)).searchStatus(),
    // Host-index consent requires the desktop operator’s settings surface.
    setSearchEnabled: () => Promise.reject(new Error('unsupported')),
    clearSearchIndex: () =>
      Promise.reject(new Error('Clearing Agent Session History is unavailable in the browser.')),
    listSessions: async (args?: AiVaultListArgs) => {
      if (
        args?.scopeOnly &&
        (!isRuntimeTarget(args.executionHostScope) || !args.scopePaths?.length)
      ) {
        throw new Error('Scoped Session History requires a known runtime and workspace paths.')
      }
      if (args?.executionHostScope !== 'all') {
        return listHost(args, args?.executionHostScope)
      }
      const hosts = [resolveWebExecutionHost().id, ...relays.keys()].map(toRuntimeExecutionHostId)
      const results = await Promise.all(
        hosts.map((host) =>
          listHost({ ...args, scopePaths: undefined, afterFingerprint: undefined }, host).catch(
            (error: unknown) => webAiVaultUnavailableResult(host, hostFailureDiagnostic(error))
          )
        )
      )
      return truncateAiVaultListResult(
        {
          sessions: results
            .flatMap((result) => result.sessions)
            .sort(
              (a, b) =>
                Date.parse(b.updatedAt ?? b.modifiedAt) - Date.parse(a.updatedAt ?? a.modifiedAt)
            ),
          issues: results.flatMap((result) => result.issues),
          scannedAt: results
            .map((result) => result.scannedAt)
            .sort()
            .at(-1)!,
          hiddenRowCount: results.reduce((count, result) => count + (result.hiddenRowCount ?? 0), 0)
        },
        requestedAiVaultSessionDepth(args)
      )
    },
    resolveSessionTitles: async (args: AiVaultSessionTitlesArgs) => {
      const host = toRuntimeExecutionHostId(resolveWebExecutionHost(args.executionHostScope).id)
      return callRuntimeResult(
        'aiVault.resolveSessionTitles',
        { requests: args.requests },
        undefined,
        undefined,
        host
      )
    },
    // No RPC cancel verb; refreshId drops late results, but the unused scan runs until its timeout.
    cancelListSessions: () => Promise.resolve(),
    prepareSessionResume: async (args: AiVaultPrepareSessionResumeRequest) => {
      const copying = 'copyCommandOnly' in args
      const environment = resolveWebExecutionHost(args.executionHostId)
      let beforeSend: (() => void) | undefined
      if (copying) {
        if (args.hostPairingRevision === undefined) {
          return { useRealCodexHome: false }
        }
        beforeSend = () => assertEnvironmentPairing(environment.id, args.hostPairingRevision)
      }
      return callRuntimeResult(
        'aiVault.prepareSessionResume',
        runtimeAiVaultResumeParams(args),
        copying ? AI_VAULT_COPY_COMMAND_TIMEOUT_MS : undefined,
        undefined,
        toRuntimeExecutionHostId(environment.id),
        beforeSend
      ).catch((error: unknown) => {
        // An older server doesn't know the question; the row stands as it is.
        if (
          'chatFolder' in args &&
          error instanceof RuntimeRpcCallError &&
          error.code === 'invalid_argument'
        ) {
          return { useRealCodexHome: false }
        }
        throw error
      })
    },
    prepareSessionHandoff: async (args: AiVaultSessionHandoffArgs) => {
      const host = toRuntimeExecutionHostId(resolveWebExecutionHost(args.executionHostId).id)
      const result = await callRuntimeResult<unknown>(
        'aiVault.prepareSessionHandoff',
        { agent: args.agent, filePath: args.filePath, sessionId: args.sessionId },
        AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS,
        undefined,
        host
      )
      return readAiVaultSessionHandoffResult(result)
    },
    // Why: no server-side RPC for subagent transcript listing yet, so report an empty (not erroring) result.
    listSubagentSessions: () => Promise.resolve({ sessions: [], issues: [] }),
    // Why: full first-prompt re-parse is local-FS only; web/runtime falls back to preview text.
    getFirstUserPrompt: () => Promise.resolve({ prompt: null }),
    deleteSession: async (args: AiVaultDeleteSessionArgs) => {
      const environment = resolveWebExecutionHost(args.executionHostId)
      return readRuntimeAiVaultDeleteSessionResponse(
        await callEnvironmentEnvelope(
          environment.id,
          'aiVault.deleteSession',
          runtimeAiVaultDeleteSessionParams(args),
          undefined,
          args.expectedEnvironmentPairingRevision ??
            environment.pairingRevision ??
            environment.createdAt
        ),
        args.agent
      )
    },
    onWindowFocused: () => noopUnsubscribe,
    // Why: the runtime RPC has no progress stream, so the panel keeps its plain spinner here.
    getScanProgress: () => Promise.resolve(null),
    onScanProgress: () => noopUnsubscribe,
    onScanPartialSessions: () => noopUnsubscribe
  }
}

async function listHost(
  args: AiVaultListArgs | undefined,
  host?: ExecutionHostId
): Promise<AiVaultListResult> {
  if (host !== undefined && host !== 'local' && !isRuntimeTarget(host)) {
    throw new Error('Unsupported Session History target')
  }
  const environment = resolveWebExecutionHost(host)
  const executionHostId = toRuntimeExecutionHostId(environment.id)
  const hostPairingRevision = environment.pairingRevision ?? environment.createdAt
  // Why: no local filesystem in the browser, so every history scan runs on and is stamped as the paired runtime host.
  return callRuntimeResult(
    'aiVault.listSessions',
    {
      includeArchived: args?.includeArchived,
      includeAntigravityIdeSessions: args?.includeAntigravityIdeSessions,
      limit: args?.limit,
      unlimited: args?.unlimited,
      force: args?.force,
      ...(args?.afterFingerprint !== undefined ? { afterFingerprint: args.afterFingerprint } : {}),
      ...(args?.executionHostScope === executionHostId && args.scopePaths?.length
        ? { scopePaths: args.scopePaths }
        : {}),
      ...(args?.scopeOnly === true ? { scopeOnly: true } : {}),
      executionHostId
    },
    undefined,
    undefined,
    executionHostId
  ).then((result) =>
    // Fence later host mutations on these rows to the pairing that listed them.
    result.sessions
      ? {
          ...result,
          issues: result.issues.map((issue) => ({ ...issue, executionHostId })),
          sessions: result.sessions.map((session) => ({
            ...session,
            executionHostId,
            hostPairingRevision,
            id: `${executionHostId}:${session.agent}:${session.sessionId}:${session.filePath}`
          }))
        }
      : result
  )
}

function isRuntimeTarget(scope: string | undefined): boolean {
  const host = parseRoutableExecutionHostId(scope)
  return host?.kind === 'runtime' && toRuntimeExecutionHostId(host.environmentId) === scope
}

function hostFailureDiagnostic(error: unknown): string {
  const failure = toRemoteRuntimeClientErrorLike(error)
  if (isRecoverableRemoteRuntimeConnectionError(failure)) {
    return failure.code || 'connection unavailable'
  }
  if (isMethodUnknown(failure)) {
    return String(failure.code)
  }
  if (
    failure.code === 'forbidden' ||
    failure.code === 'unauthorized' ||
    failure.code === 'runtime_manually_disconnected'
  ) {
    return failure.code
  }
  if (error instanceof RuntimeConnectionChangedBeforeSendError) {
    return 'pairing changed'
  }
  if (failure.message === 'Request timed out: aiVault.listSessions') {
    return 'request timeout'
  }
  if (failure.message === 'runtime_manually_disconnected') {
    return 'runtime_manually_disconnected'
  }
  throw error
}

export function webAiVaultUnavailableResult(
  executionHostId: ExecutionHostId,
  messageDetail?: string
): AiVaultListResult {
  return {
    sessions: [],
    issues: [
      {
        executionHostId,
        agent: 'codex',
        kind: 'host',
        messageDetail,
        path: executionHostId,
        message: translate(
          'auto.web.webPreloadApi.aiVaultUnavailableForHost',
          'Agent Session History is not available for this execution host.'
        )
      }
    ],
    scannedAt: new Date().toISOString()
  }
}
