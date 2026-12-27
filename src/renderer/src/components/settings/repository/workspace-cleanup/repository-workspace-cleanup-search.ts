import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { canManageWorkspaceCleanup } from '../../workspace-cleanup/workspace-cleanup-target'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function resolveRepoWorkspaceCleanupOwner(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>
): RuntimeClientTarget | null {
  const parsed =
    getRepoSshConnectionId(repo) === null
      ? parseRoutableExecutionHostId(getRepoExecutionHostId(repo))
      : null
  const owner: RuntimeClientTarget | null =
    !parsed || parsed.kind === 'ssh'
      ? null
      : parsed.kind === 'runtime'
        ? { kind: 'environment', environmentId: parsed.environmentId }
        : { kind: 'local' }
  return owner && canManageWorkspaceCleanup(owner) ? owner : null
}

export function getRepositoryWorkspaceCleanupSearchEntry(
  repo: Repo,
  t: Translate = translate
): SettingsSearchEntry {
  return {
    title: t('components.settings.repository.workspaceCleanup.rules', 'Cleanup rules'),
    description: t(
      'components.settings.repository.workspaceCleanup.rulesDescription',
      'Which workspace cleanup rules apply to this project.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['components.settings.repository.workspaceCleanup.keywordCleanup', 'cleanup'],
        ['components.settings.repository.workspaceCleanup.keywordDelete', 'delete'],
        ['components.settings.repository.workspaceCleanup.keywordMerged', 'merged']
      ],
      t
    )
  }
}

export function getRepositoryWorkspaceCleanupSearchEntries(
  repo: Repo,
  t: Translate = translate
): SettingsSearchEntry[] {
  return resolveRepoWorkspaceCleanupOwner(repo)
    ? [getRepositoryWorkspaceCleanupSearchEntry(repo, t)]
    : []
}
