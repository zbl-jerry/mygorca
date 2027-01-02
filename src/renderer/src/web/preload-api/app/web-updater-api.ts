import type { PreloadApi } from '../../../../../preload/api-types'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { translate } from '@/i18n/i18n'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo, invokeMygo } from '@/web/mygo'
import { noopUnsubscribe } from '../web-storage'

export type MygoDesktopUpdateState = {
  currentVersion: string
  upstreamTag: string
  enabled: boolean
  phase: 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'installing' | 'error'
  availableVersion?: string
  notes?: string
  downloaded?: number
  total?: number
  checkedAt?: string
  lastError?: string
  previousBundlePending: boolean
  recoveryError?: string
  adoptedHost: boolean
}

/** A native confirmation the user declined is not a failed update. */
export function isMygoUpdateCancelled(error: unknown): boolean {
  return error instanceof Error && /\b(cancelled|canceled)\b/i.test(error.message)
}

export function mapMygoUpdateState(
  state: MygoDesktopUpdateState,
  userInitiated: boolean
): UpdateStatus {
  if (!state.enabled || state.previousBundlePending) {
    return { state: 'idle' }
  }
  switch (state.phase) {
    case 'checking':
      return { state: 'checking', userInitiated }
    case 'available':
      if (!state.availableVersion) {
        return { state: 'idle' }
      }
      return {
        state: 'available',
        version: state.availableVersion,
        changelog: null
      }
    case 'up-to-date':
      return { state: 'not-available', userInitiated }
    case 'downloading': {
      const percent =
        state.total && state.total > 0 && state.downloaded && state.downloaded > 0
          ? Math.min(100, Math.max(0, Math.round((state.downloaded / state.total) * 100)))
          : 0
      return {
        state: 'downloading',
        version: state.availableVersion || state.currentVersion,
        percent
      }
    }
    case 'installing':
      return {
        state: 'downloaded',
        version: state.availableVersion || state.currentVersion,
        installing: true
      }
    case 'idle':
      return { state: 'idle' }
    case 'error':
      return {
        state: 'error',
        message: state.lastError || 'Could not verify the update feed',
        ...(state.availableVersion ? { version: state.availableVersion } : {}),
        retryable: true,
        userInitiated
      }
  }
}

export function createUpdaterApi(): NonNullable<Partial<PreloadApi>['updater']> {
  // Only desktop main can produce Linux install recovery; reject fake web results. Allocate each Error at the caller for its stack.
  const desktopOnlyMessage = 'Linux package install recovery is only available in the desktop app.'
  const useMygoUpdater = selfHosted && hasMygo()

  if (!useMygoUpdater) {
    return {
      getVersion: () => Promise.resolve('web'),
      getStatus: () => Promise.resolve({ state: 'idle' } as never),
      check: () => Promise.resolve(),
      download: () => Promise.resolve(),
      quitAndInstall: () => Promise.resolve({ accepted: false, reason: 'unsupported-install' }),
      getInstallReadiness: () => Promise.resolve({ ok: false, reason: 'unsupported-install' }),
      dismissNudge: () => Promise.resolve(),
      dismissAvailableUpdate: () => Promise.resolve(),
      snoozeRequiredUpdate: () => Promise.resolve(),
      getLinuxPackageInstallInstructions: () => Promise.reject(new Error(desktopOnlyMessage)),
      showLinuxPackage: () => Promise.reject(new Error(desktopOnlyMessage)),
      // Why: the web client cannot install a desktop build, so channel switching
      // reports unavailable rather than an empty list that looks like a fetch miss.
      listBuilds: (channel) =>
        Promise.resolve({
          ok: false,
          channel,
          message: translate(
            'auto.components.settings.ReleaseChannelSection.webUnavailable',
            'Switching builds is only available in the desktop app.'
          )
        }),
      onStatus: () => noopUnsubscribe,
      onClearDismissal: () => noopUnsubscribe
    }
  }

  let userInitiatedCheck = false
  let terminalEventSequence = 0
  const statusListeners = new Set<(status: UpdateStatus) => void>()
  const clearDismissalListeners = new Set<() => void>()

  const emitStatus = (status: UpdateStatus): void => {
    for (const listener of statusListeners) {
      listener(status)
    }
  }

  const onWindowUpdateState = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: MygoDesktopUpdateState = event.detail
    if (!detail || typeof detail !== 'object') {
      return
    }
    const status = mapMygoUpdateState(detail, userInitiatedCheck)
    if (detail.phase !== 'checking') {
      terminalEventSequence += 1
      userInitiatedCheck = false
    }
    emitStatus(status)
  }

  return {
    getVersion: () =>
      invokeMygo<MygoDesktopUpdateState>('update.status')
        .then((state) => state?.currentVersion || 'web')
        .catch(() => 'web'),
    getStatus: () =>
      invokeMygo<MygoDesktopUpdateState>('update.status')
        .then((state) => mapMygoUpdateState(state, userInitiatedCheck))
        .catch(() => ({ state: 'idle' })),
    check: async () => {
      userInitiatedCheck = true
      const seqBeforeCheck = terminalEventSequence
      for (const listener of clearDismissalListeners) {
        listener()
      }
      try {
        const next = await invokeMygo<MygoDesktopUpdateState>('update.check')
        if (terminalEventSequence !== seqBeforeCheck) {
          return
        }
        const status = mapMygoUpdateState(next, true)
        userInitiatedCheck = false
        emitStatus(status)
      } catch (error) {
        if (terminalEventSequence !== seqBeforeCheck) {
          return
        }
        userInitiatedCheck = false
        emitStatus({
          state: 'error',
          message: error instanceof Error ? error.message : 'Could not verify the update feed',
          retryable: true,
          userInitiated: true
        })
      }
    },
    download: async () => {
      await invokeMygo<MygoDesktopUpdateState>('update.install')
    },
    quitAndInstall: async () => {
      try {
        await invokeMygo<MygoDesktopUpdateState>('update.install')
        return { accepted: true }
      } catch {
        return { accepted: false, reason: 'unsupported-install' }
      }
    },
    getInstallReadiness: () => Promise.resolve({ ok: true }),
    dismissNudge: () => Promise.resolve(),
    dismissAvailableUpdate: () => Promise.resolve(),
    snoozeRequiredUpdate: () => Promise.resolve(),
    getLinuxPackageInstallInstructions: () => Promise.reject(new Error(desktopOnlyMessage)),
    showLinuxPackage: () => Promise.reject(new Error(desktopOnlyMessage)),
    listBuilds: (channel) =>
      Promise.resolve({
        ok: false,
        channel,
        message: translate(
          'auto.components.settings.ReleaseChannelSection.webUnavailable',
          'Switching builds is only available in the desktop app.'
        )
      }),
    onStatus: (callback) => {
      if (statusListeners.size === 0) {
        window.addEventListener('mygorca-update-state', onWindowUpdateState)
      }
      statusListeners.add(callback)
      return () => {
        statusListeners.delete(callback)
        if (statusListeners.size === 0) {
          window.removeEventListener('mygorca-update-state', onWindowUpdateState)
        }
      }
    },
    onClearDismissal: (callback) => {
      clearDismissalListeners.add(callback)
      return () => {
        clearDismissalListeners.delete(callback)
      }
    }
  }
}
