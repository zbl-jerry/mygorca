import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  useBranchCompareRequest,
  type BranchCompareRequestOptions,
  type BranchCompareRefreshKind
} from './use-branch-compare-request'
import { appStoreActions } from '@/store/actions'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import { wslBranchCompareRefusals } from './wsl-status-refusals'
import { useWslRefusalRecovery } from './use-refresh-on-host-contact'
import { useAppStore } from '@/store/index'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import { shouldClearBranchCompareForMissingBase } from '../../../../../../shared/source-control/decisions/source-control-base-ref-resolution'
import { slowTaskRequiredIdleMs } from '../../../../lib/source-control/refresh/coalesced-poll-runner'
import { useBranchCompareRefreshTriggers } from './use-branch-compare-refresh-triggers'
import { runWithFinally } from '@/lib/run-with-finally'

// Slow polls idle for their own duration; explicit mutation/base/manual refreshes remain immediate.
export const BRANCH_REFRESH_INTERVAL_MS = 30_000
const BRANCH_REFRESH_IDLE_MULTIPLIER = 1
const BRANCH_REFRESH_MAX_INTERVAL_MS = 5 * 60_000

type BranchComparePacing = { lastRunEndedAt: number; lastRunDurationMs: number }

function branchCompareAllowedAt(pacing: BranchComparePacing | undefined): number {
  if (!pacing) {
    return -Infinity
  }
  return (
    pacing.lastRunEndedAt +
    slowTaskRequiredIdleMs(
      pacing.lastRunDurationMs,
      BRANCH_REFRESH_IDLE_MULTIPLIER,
      BRANCH_REFRESH_INTERVAL_MS,
      BRANCH_REFRESH_MAX_INTERVAL_MS
    )
  )
}

export function useSourceControlBranchCompare(
  options: BranchCompareRequestOptions & {
    defaultBaseRefPending: boolean
    isBranchVisible: boolean
    activeGitStatusHead: string | null
    remoteStatus: GitUpstreamStatus | undefined
  }
) {
  const {
    activeWorktreeId,
    worktreePath,
    compareBaseRef,
    defaultBaseRefPending,
    isFolder,
    isBranchVisible,
    remoteStatus
  } = options
  const branchCompareInFlightRef = useRef(false)
  const branchCompareRerunRef = useRef<BranchCompareRefreshKind | null>(null)
  const branchCompareRunPromiseRef = useRef<Promise<void> | null>(null)
  const branchCompareRecoveryPendingRef = useRef(false)
  const refreshBranchCompareRef = useRef<() => Promise<void>>(async () => {})
  const recoverBranchCompareRef = useRef<() => Promise<void>>(async () => {})
  const startBranchCompareRef = useRef<(kind: BranchCompareRefreshKind) => Promise<void>>(
    async () => {}
  )
  const branchComparePollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const branchComparePollEnabledRef = useRef(false)
  // Same-id worktrees on different owners have independent polling budgets.
  const branchComparePacingByOwnerRef = useRef(new Map<string, BranchComparePacing>())
  const scheduleBranchComparePollRef = useRef<() => void>(() => {})

  const { ownerKey, isCurrentOwner, runBranchCompare, ...manualActions } = useBranchCompareRequest(
    options,
    refreshBranchCompareRef
  )
  useLayoutEffect(() => {
    return () => {
      // Never replay a queued click through the next owner's callbacks.
      branchCompareRerunRef.current = null
      branchCompareRecoveryPendingRef.current = false
    }
  }, [ownerKey])

  // The next read can queue behind the previous host. Hide its cached rows before paint.
  useLayoutEffect(() => {
    if (activeWorktreeId && isBranchVisible && !isFolder) {
      appStoreActions.clearGitBranchCompare(activeWorktreeId, { preserveForOwner: ownerKey })
    }
  }, [activeWorktreeId, isBranchVisible, isFolder, ownerKey])

  const clearBranchComparePollTimer = useCallback((): void => {
    if (branchComparePollTimerRef.current !== null) {
      clearTimeout(branchComparePollTimerRef.current)
      branchComparePollTimerRef.current = null
    }
  }, [])

  const scheduleBranchComparePoll = useCallback((): void => {
    if (
      !activeWorktreeId ||
      !branchComparePollEnabledRef.current ||
      branchComparePollTimerRef.current !== null
    ) {
      return
    }
    const now = Date.now()
    const allowedAt = branchCompareAllowedAt(branchComparePacingByOwnerRef.current.get(ownerKey))
    if (now >= allowedAt) {
      void startBranchCompareRef.current('interval')
      return
    }
    branchComparePollTimerRef.current = setTimeout(() => {
      branchComparePollTimerRef.current = null
      if (branchComparePollEnabledRef.current) {
        void startBranchCompareRef.current('interval')
      }
    }, allowedAt - now)
  }, [activeWorktreeId, ownerKey])

  const startBranchCompare = useCallback(
    async (kind: BranchCompareRefreshKind) => {
      if (!isCurrentOwner()) {
        return
      }
      if (kind !== 'interval') {
        clearBranchComparePollTimer()
      }
      if (branchCompareInFlightRef.current) {
        if (
          branchCompareRerunRef.current !== 'immediate' &&
          (kind !== 'interval' || branchCompareRerunRef.current === null)
        ) {
          branchCompareRerunRef.current = kind
        }
        return branchCompareRunPromiseRef.current ?? undefined
      }
      if (kind === 'interval' && activeWorktreeId) {
        const pacing = branchComparePacingByOwnerRef.current.get(ownerKey)
        if (Date.now() < branchCompareAllowedAt(pacing)) {
          scheduleBranchComparePoll()
          return
        }
      }
      clearBranchComparePollTimer()
      branchCompareInFlightRef.current = true
      const startedAt = Date.now()
      const runPromise = runWithFinally(
        // Serialize comparisons and collapse skipped ticks into one trailing refresh to bound Git subprocesses.
        () => runBranchCompare(kind),
        async () => {
          const endedAt = Date.now()
          if (activeWorktreeId) {
            // Pace the worktree this run compared, even if the panel has moved on since.
            branchComparePacingByOwnerRef.current.set(ownerKey, {
              lastRunEndedAt: endedAt,
              lastRunDurationMs: endedAt - startedAt
            })
          }
          branchCompareInFlightRef.current = false
          const rerunKind = branchCompareRerunRef.current
          branchCompareRerunRef.current = null
          const recoveryPending = branchCompareRecoveryPendingRef.current
          branchCompareRecoveryPendingRef.current = false
          if (rerunKind === 'immediate') {
            await refreshBranchCompareRef.current()
          } else if (recoveryPending) {
            await recoverBranchCompareRef.current()
          } else if (rerunKind === 'interval') {
            scheduleBranchComparePollRef.current()
          }
        }
      )
      branchCompareRunPromiseRef.current = runPromise
      await runPromise.finally(() => {
        if (branchCompareRunPromiseRef.current === runPromise) {
          branchCompareRunPromiseRef.current = null
        }
      })
    },
    [
      activeWorktreeId,
      clearBranchComparePollTimer,
      isCurrentOwner,
      ownerKey,
      runBranchCompare,
      scheduleBranchComparePoll
    ]
  )
  const refreshBranchCompare = useCallback(
    () => startBranchCompare('immediate'),
    [startBranchCompare]
  )
  const recoverBranchCompare = useCallback((): Promise<void> => {
    const summary = useAppStore.getState().gitBranchCompareSummaryByWorktree[activeWorktreeId ?? '']
    // Recover visible data immediately when results are missing, failed, loading, or for another base.
    if (
      summary &&
      summary.status !== 'loading' &&
      summary.status !== 'error' &&
      summary.baseRef === compareBaseRef
    ) {
      scheduleBranchComparePoll()
      return Promise.resolve()
    }
    if (branchCompareInFlightRef.current) {
      branchCompareRecoveryPendingRef.current = true
      return branchCompareRunPromiseRef.current ?? Promise.resolve()
    }
    return refreshBranchCompareRef.current()
  }, [activeWorktreeId, compareBaseRef, scheduleBranchComparePoll])
  // Publish before consumer effects, never during render where discarded renders could install callbacks.
  useLayoutEffect(() => {
    refreshBranchCompareRef.current = refreshBranchCompare
    recoverBranchCompareRef.current = recoverBranchCompare
    startBranchCompareRef.current = startBranchCompare
    scheduleBranchComparePollRef.current = scheduleBranchComparePoll
  }, [recoverBranchCompare, refreshBranchCompare, scheduleBranchComparePoll, startBranchCompare])

  // A stopped WSL distro refused this compare; once that distro runs, replace its error (STA-25107).
  useWslRefusalRecovery(wslBranchCompareRefusals, activeWorktreeId, () => {
    if (isBranchVisible && compareBaseRef && !isFolder && isWindowVisible()) {
      void refreshBranchCompareRef.current()
    }
  })

  useBranchCompareRefreshTriggers({ ...options, refreshBranchCompareRef })

  useEffect(() => {
    if (!activeWorktreeId || !worktreePath || !isBranchVisible || !compareBaseRef || isFolder) {
      return
    }
    // HEAD changes refresh immediately; visible polling catches base/remote changes that do not move HEAD.
    branchComparePollEnabledRef.current = true
    const stopInterval = installWindowVisibilityInterval({
      run: () => void startBranchCompareRef.current('interval'),
      runOnVisible: () => void recoverBranchCompareRef.current(),
      jitterOnVisible: true,
      slowWhileUnfocused: true,
      intervalMs: BRANCH_REFRESH_INTERVAL_MS
    })
    return () => {
      branchComparePollEnabledRef.current = false
      clearBranchComparePollTimer()
      stopInterval()
    }
  }, [
    activeWorktreeId,
    clearBranchComparePollTimer,
    compareBaseRef,
    isBranchVisible,
    isFolder,
    ownerKey,
    worktreePath
  ])

  useEffect(() => {
    // Reopening the panel can leave upstream status ready while the default is still loading.
    if (
      !activeWorktreeId ||
      defaultBaseRefPending ||
      !shouldClearBranchCompareForMissingBase({
        isFolder,
        compareBaseRef,
        remoteStatus
      })
    ) {
      return
    }
    appStoreActions.clearGitBranchCompare(activeWorktreeId)
  }, [activeWorktreeId, compareBaseRef, defaultBaseRefPending, isFolder, remoteStatus])

  return {
    refreshBranchCompare,
    refreshBranchCompareRef,
    ...manualActions
  }
}
