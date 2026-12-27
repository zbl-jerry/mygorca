import { useCallback, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { subscribeAppStoreEntry } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { requireGitOwnerTarget } from './worktree-git-owner-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  branchCompareFailure,
  readSourceControlBranchCompare,
  type ReviewCompareBase
} from './read-branch-compare'

let nextCompareRequest = 0
function newCompareRequestKey(ownerKey: string): string {
  return `${ownerKey}${++nextCompareRequest}`
}

export type BranchCompareRefreshKind = 'immediate' | 'interval'
export type BranchCompareRequestOptions = {
  activeConnectionId: string | null
  activeRepoTarget: RuntimeClientTarget | null
  activeWorktreeId: string | null
  worktreePath: string | null
  compareBaseRef: string | null
  reviewCompareBase: ReviewCompareBase | null
  isFolder: boolean
  branchName: string
}

type ManualRefresh = {
  started: () => void
  finish: (outcome?: 'success' | 'error') => void
}

function useManualBranchCompare(
  worktreeId: string | null,
  base: string | null,
  refresh: RefObject<() => Promise<void>>,
  isCurrentOwner: () => boolean
) {
  const t = useTranslate()
  const id = useId()
  const [isRefreshingBranchCompare, setIsRefreshingBranchCompare] = useState(false)
  const manualRefreshRef = useRef<ManualRefresh | null>(null)
  useLayoutEffect(
    () => () => manualRefreshRef.current?.finish(),
    [worktreeId, base, isCurrentOwner]
  )

  const refreshBranchCompareManually = (): void => {
    if (!worktreeId || !base || manualRefreshRef.current || !isCurrentOwner()) {
      return
    }
    setIsRefreshingBranchCompare(true)
    let unsubscribe: (() => void) | undefined
    const timer = setTimeout(() => {
      toast.loading(
        t(
          'auto.components.right.sidebar.SourceControl.compareLoadingAgainst',
          'Comparing against {{base}}',
          { base }
        ),
        { id }
      )
    }, 200)
    const finish = (outcome?: 'success' | 'error'): void => {
      if (manualRefreshRef.current?.finish !== finish) {
        return
      }
      clearTimeout(timer)
      unsubscribe?.()
      manualRefreshRef.current = null
      setIsRefreshingBranchCompare(false)
      if (!outcome) {
        toast.dismiss(id)
      } else if (outcome === 'success') {
        toast.success(
          t(
            'auto.components.right.sidebar.SourceControl.compareRefreshed',
            'Branch compare refreshed'
          ),
          { id }
        )
      } else {
        toast.error(
          t('auto.components.right.sidebar.SourceControl.97d8b03cdf', 'Branch compare failed'),
          { id }
        )
      }
    }
    manualRefreshRef.current = {
      finish,
      started: () => {
        // Once our key is installed, any replacement or clear supersedes this request.
        unsubscribe = subscribeAppStoreEntry(
          'gitBranchCompareRequestKeyByWorktree',
          worktreeId,
          () => finish()
        )
      }
    }
    // A skipped or rejected run may never reach the result handler.
    void refresh.current().then(
      () => finish(),
      () => finish('error')
    )
  }
  return { manualRefreshRef, refreshBranchCompareManually, isRefreshingBranchCompare }
}

export function useBranchCompareRequest(
  {
    activeConnectionId,
    activeRepoTarget,
    activeWorktreeId,
    worktreePath,
    compareBaseRef,
    reviewCompareBase,
    isFolder,
    branchName
  }: BranchCompareRequestOptions,
  refreshBranchCompareRef: RefObject<() => Promise<void>>
) {
  const ownerKey = `branch-compare:${JSON.stringify([
    activeWorktreeId,
    worktreePath,
    activeRepoTarget,
    activeConnectionId
  ])}:`
  const ownerRef = useRef<{ key: string } | null>(null)
  const isCurrentOwner = useCallback(() => ownerRef.current?.key === ownerKey, [ownerKey])
  useLayoutEffect(() => {
    // A round trip to the same host must not revive an outstanding read from its previous visit.
    ownerRef.current = { key: ownerKey }
    return () => {
      ownerRef.current = null
    }
  }, [ownerKey])
  const { manualRefreshRef, ...manualActions } = useManualBranchCompare(
    activeWorktreeId,
    isFolder || !worktreePath ? null : compareBaseRef,
    refreshBranchCompareRef,
    isCurrentOwner
  )
  const runBranchCompare = useCallback(
    async (kind: BranchCompareRefreshKind) => {
      if (!activeWorktreeId || !worktreePath || !compareBaseRef || isFolder) {
        return
      }
      // A click during a poll belongs to the queued immediate run, not the poll.
      const manual = kind === 'immediate' ? manualRefreshRef.current : null
      const owner = ownerRef.current
      const stillCurrent = () => ownerRef.current === owner
      const requestKey = newCompareRequestKey(ownerKey)
      appStoreActions.beginGitBranchCompareRequest(activeWorktreeId, requestKey, compareBaseRef, {
        preserveForOwner: ownerKey
      })
      manual?.started()
      let result: Awaited<ReturnType<typeof readSourceControlBranchCompare>>
      try {
        result = await readSourceControlBranchCompare(
          {
            // Compare on the repo owner, which may differ from the focused host.
            target: requireGitOwnerTarget(activeRepoTarget),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId: activeConnectionId ?? undefined
          },
          compareBaseRef,
          reviewCompareBase,
          kind,
          stillCurrent
        )
      } catch (error) {
        result = branchCompareFailure(compareBaseRef, branchName, error)
      }
      if (!stillCurrent()) {
        return
      }
      const accepted = appStoreActions.setGitBranchCompareResult(
        activeWorktreeId,
        requestKey,
        result
      )
      manual?.finish(
        accepted ? (result.summary.status === 'ready' ? 'success' : 'error') : undefined
      )
    },
    [
      manualRefreshRef,
      activeConnectionId,
      activeRepoTarget,
      activeWorktreeId,
      branchName,
      compareBaseRef,
      isFolder,
      ownerKey,
      reviewCompareBase,
      worktreePath
    ]
  )

  return { ownerKey, isCurrentOwner, runBranchCompare, ...manualActions }
}
