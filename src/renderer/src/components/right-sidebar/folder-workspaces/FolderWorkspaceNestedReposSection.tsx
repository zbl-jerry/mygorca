import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type {
  MultiRepoRepositoryStatus,
  MultiRepoWorkspaceStatusSnapshot
} from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'

// Web's fallback proxy synthesizes callable properties even for absent methods.
export function hasMultiRepoStatus(): boolean {
  const projects = window.api?.projects
  return (
    !!projects &&
    'getMultiRepoStatus' in projects &&
    typeof projects.getMultiRepoStatus === 'function'
  )
}

export async function readMultiRepoStatus(
  args: Parameters<typeof window.api.projects.getMultiRepoStatus>[0]
): Promise<MultiRepoWorkspaceStatusSnapshot | null> {
  const snapshot = await window.api.projects.getMultiRepoStatus(args)
  return Array.isArray(snapshot?.repositories) ? snapshot : null
}

export function useNestedRepoStatus(folderWorkspace: FolderWorkspace | null) {
  const folderId = folderWorkspace?.id
  const folderPath = folderWorkspace?.folderPath
  const taskFolderMembers = folderWorkspace?.taskFolderMembers
  const supported =
    !!folderPath &&
    !folderWorkspace?.connectionId &&
    (!folderWorkspace?.executionHostId ||
      folderWorkspace.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
    hasMultiRepoStatus()
  const target = useMemo(
    () => (supported ? { folderId, folderPath } : null),
    [supported, folderId, folderPath]
  )
  const [read, setRead] = useState<{
    target: NonNullable<typeof target>
    snapshot?: MultiRepoWorkspaceStatusSnapshot
    phase: 'busy' | 'ready' | 'failed' | 'unsupported'
  } | null>(null)
  const refresh = useRef<(() => void) | null>(null)
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    2500,
    'text-xs text-muted-foreground'
  )

  useLayoutEffect(() => {
    clear()
    if (!target) {
      return
    }
    let active = true
    let reading = false
    const load = async (manual: boolean): Promise<void> => {
      if (!active || reading) {
        return
      }
      reading = true
      setRead((last) => ({
        target,
        phase: 'busy',
        snapshot: last?.target === target ? last.snapshot : undefined
      }))
      try {
        const snapshot = await readMultiRepoStatus({
          workspaceRoot: target.folderPath,
          explicitMembers: taskFolderMembers,
          discoverNested: true
        })
        if (!active) {
          return
        }
        if (!snapshot) {
          refresh.current = null
          setRead({ target, phase: 'unsupported' })
        } else {
          setRead({ target, phase: 'ready', snapshot })
          if (manual) {
            announce(translate('web.mygo.refreshed', 'Refreshed'))
          }
        }
      } catch {
        if (active) {
          setRead((last) => (last?.target === target ? { ...last, phase: 'failed' } : last))
        }
      }
      reading = false
    }
    refresh.current = () => {
      clear()
      void load(true)
    }
    // Skip a superseded mount before starting the uncancellable scan.
    queueMicrotask(() => void load(false))
    return () => {
      active = false
      refresh.current = null
    }
  }, [target, taskFolderMembers, announce, clear])

  const current = read?.target === target ? read : null
  return {
    snapshot: current?.snapshot,
    busy: !!target && (!current || current.phase === 'busy'),
    failed: current?.phase === 'failed',
    canRefresh: !!target && current?.phase !== 'unsupported',
    refresh: () => refresh.current?.(),
    statusRegion
  }
}

export function FolderWorkspaceNestedReposSection({
  status
}: {
  status: ReturnType<typeof useNestedRepoStatus>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { snapshot, busy, failed, canRefresh, refresh, statusRegion } = status
  if (!canRefresh) {
    return null
  }
  return (
    <>
      {statusRegion}
      {busy && (
        <DelayedLoadingStatus
          label={t('sourceControl.multiRepo.loadingOverview', 'Checking repositories…')}
        />
      )}
      {failed && (
        <div className="flex items-center gap-2 px-1 text-xs text-destructive" role="alert">
          <span>
            {snapshot
              ? t(
                  'auto.components.status.bar.tooltip.a9a318b7a3',
                  'Refresh failed — showing cached data'
                )
              : t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')}
          </span>
          <Button variant="link" size="sm" onClick={refresh}>
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      )}
      {snapshot && snapshot.repositories.length > 0 && <RepositoryStatusList snapshot={snapshot} />}
    </>
  )
}

export function RepositoryStatusList({
  snapshot
}: {
  snapshot: MultiRepoWorkspaceStatusSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('sourceControl.multiRepo.heading', 'Workspace repositories ({{count}})', {
          count: snapshot.repositories.length
        })}
      </div>
      {snapshot.repositories.map((repo) => (
        <RepositoryStatusSection key={repo.rootPath} repo={repo} />
      ))}
    </div>
  )
}

const RepositoryStatusSection = memo(function RepositoryStatusSection({
  repo
}: {
  repo: MultiRepoRepositoryStatus
}): React.JSX.Element {
  const t = useTranslate()
  const [toggledTo, setToggledTo] = useState<boolean | null>(null)
  const isCollapsed = toggledTo ?? repo.changes.length === 0
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <button
        aria-expanded={!isCollapsed}
        type="button"
        onClick={() => setToggledTo(!isCollapsed)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent"
      >
        {isCollapsed ? (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="truncate font-medium text-foreground">{repo.displayName}</span>
          {repo.branch ? (
            <span className="flex min-w-0 items-center gap-1 font-mono text-2xs text-muted-foreground">
              <GitBranch className="size-3 shrink-0" />
              <span className="truncate" title={repo.branch}>
                {repo.branch}
              </span>
            </span>
          ) : null}
        </span>
        <Badge variant="secondary" className="shrink-0">
          {repo.error
            ? t('sourceControl.multiRepo.unavailable', 'Unavailable')
            : (repo.statusLength ?? repo.changes.length)}
        </Badge>
      </button>
      <Collapse open={!isCollapsed}>
        <div className="border-t border-border px-3 py-2">
          {repo.error ? (
            <p className="text-2xs text-destructive wrap-anywhere">{repo.error}</p>
          ) : repo.changes.length === 0 ? (
            <p className="text-2xs text-muted-foreground">
              {t('sourceControl.multiRepo.clean', 'Working tree clean')}
            </p>
          ) : (
            <ul className="space-y-1">
              {repo.changes.map((change) => (
                <li
                  key={change.path}
                  className="flex items-center justify-between gap-2 font-mono text-2xs"
                >
                  <span className="truncate text-foreground">{change.path}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {change.untracked
                      ? 'U'
                      : change.staged && change.unstaged
                        ? `${change.indexStatus}${change.worktreeStatus}`
                        : change.staged
                          ? change.indexStatus
                          : change.worktreeStatus}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Collapse>
    </section>
  )
})
