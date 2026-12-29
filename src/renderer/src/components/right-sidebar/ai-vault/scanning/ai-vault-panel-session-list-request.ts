import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import type { AppState } from '@/store/types'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { resolveAiVaultHostScopeDefaults } from '../scope/ai-vault-host-scope'
import { DEFAULT_AI_VAULT_SCOPE } from '../scope/ai-vault-scope-state'
import { derivePanelScanScope } from '../scope/ai-vault-panel-scan-scope'
import { buildAiVaultProjectContext } from '../scope/ai-vault-session-projects'
import { selectAiVaultPanelWorkspace } from '../scope/ai-vault-panel-workspace'
import type { AiVaultSessionListRequest } from '@/lib/agent-session/history/ai-vault-session-list-request'
import { readAiVaultViewOptions } from '../scope/ai-vault-view-options-persistence'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

/** Derive the active workspace request using the same store selectors as the panel hooks. */
export function resolveAiVaultPanelSessionListRequest(
  state: AppState,
  workspaceId: string
): AiVaultSessionListRequest {
  const { worktree, repo } = selectAiVaultPanelWorkspace(state, { worktreeId: workspaceId })
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
  const projectHostSetupProjection = getProjectHostSetupProjectionFromState(state)
  const { activeProjectKey } = buildAiVaultProjectContext({
    repos: state.repos,
    worktrees: allWorktrees,
    projectHostSetupProjection,
    activeRepo: repo,
    activeWorktree: worktree,
    sessions: []
  })
  const host = resolveAiVaultHostScopeDefaults(
    getAiVaultResumeWorkspaceExecutionHostId(state, workspaceId),
    workspaceId
  ).defaultExecutionHostScope
  const scan = derivePanelScanScope(worktree, allWorktrees, host, {
    primaryEnvironmentId: getActiveWebEnvironmentOrNull('loaded')?.id,
    scope: DEFAULT_AI_VAULT_SCOPE,
    activeProjectKey,
    projectHostSetupProjection
  })
  return {
    ...scan,
    sessionLimit: readAiVaultViewOptions().sessionLimit
  }
}
