import { structuralValuesEqual } from '../../../../shared/collections/structural-value-equality'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RepoUpdate } from './repo-state'

export function cleanupWriteAccepted(
  projectId: string,
  update: RepoUpdate['workspaceCleanupPolicy'],
  saved: Repo | null | undefined
): boolean {
  return (
    update?.mode !== 'conditional' ||
    (saved?.id === projectId &&
      structuralValuesEqual(saved.workspaceCleanupPolicy ?? null, update.policy))
  )
}

/** Only legacy, unconditional writes can be applied without an authoritative reply. */
export function mergeCleanupFallback(
  repo: Repo,
  update: RepoUpdate['workspaceCleanupPolicy']
): Repo {
  if (update === null) {
    const { workspaceCleanupPolicy: _policy, ...rest } = repo
    return rest
  }
  return update && update.mode !== 'conditional'
    ? { ...repo, workspaceCleanupPolicy: update }
    : repo
}
