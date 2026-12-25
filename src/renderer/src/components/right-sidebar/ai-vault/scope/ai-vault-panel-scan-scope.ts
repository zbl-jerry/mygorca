import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { deriveAiVaultScopeSessionPaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import type { AiVaultScope } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseRoutableExecutionHostId,
  UNRESOLVED_OWNER_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'

function runtimeOwner(row: Worktree | ProjectHostSetup) {
  const host =
    row.runtimeOwnerEnvironmentId != null
      ? toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId)
      : (('executionHostId' in row ? row.executionHostId : undefined) ?? row.hostId)
  const parsed = parseRoutableExecutionHostId(host)
  return parsed?.kind === 'runtime' && toRuntimeExecutionHostId(parsed.environmentId) === host
    ? parsed.id
    : null
}

export function derivePanelScanScope(
  active: Worktree | null,
  worktrees: readonly Worktree[],
  executionHostScope: ExecutionHostScope,
  options: {
    primaryEnvironmentId: string | undefined
    scope: AiVaultScope
    activeProjectKey: string | null
    projectHostSetupProjection: { setups: readonly ProjectHostSetup[] }
  }
): { executionHostScope: ExecutionHostScope; scopePaths: string[]; scopeOnly?: boolean } {
  if (!isWebClientLocation()) {
    return {
      executionHostScope,
      scopePaths: deriveAiVaultScopeSessionPaths(active, worktrees, options)
    }
  }
  const selectedHost =
    executionHostScope !== 'local'
      ? executionHostScope
      : options.primaryEnvironmentId
        ? toRuntimeExecutionHostId(options.primaryEnvironmentId)
        : UNRESOLVED_OWNER_HOST_ID
  if (options.scope === 'all') {
    return { executionHostScope: selectedHost, scopePaths: [] }
  }
  const owner = active && runtimeOwner(active)
  if (
    !owner ||
    (options.scope === 'workspace' ? !active?.id : !options.activeProjectKey) ||
    (selectedHost !== 'all' && selectedHost !== owner)
  ) {
    return { executionHostScope: UNRESOLVED_OWNER_HOST_ID, scopePaths: [], scopeOnly: true }
  }
  // Filter before path deduplication: two runtimes may have identical checkout paths.
  const scopePaths = deriveAiVaultScopeSessionPaths(
    active,
    worktrees.filter((row) => runtimeOwner(row) === owner),
    {
      ...options,
      projectHostSetupProjection: {
        setups: options.projectHostSetupProjection.setups.filter(
          (row) => runtimeOwner(row) === owner
        )
      }
    }
  )
  return {
    executionHostScope: scopePaths.length ? owner : UNRESOLVED_OWNER_HOST_ID,
    scopePaths,
    scopeOnly: true
  }
}
