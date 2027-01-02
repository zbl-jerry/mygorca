import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { runWithFinally } from '@/lib/run-with-finally'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo, invokeMygo } from '@/web/mygo'
import {
  isMygoUpdateCancelled,
  type MygoDesktopUpdateState as DesktopUpdateState
} from '@/web/preload-api/app/web-updater-api'
import { isMygoUpdateBusy, useMygoUpdateState } from '@/app-shell/updates/use-mygo-update-state'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

const updateOperations = {
  check: 'update.check',
  install: 'update.install',
  recovery: 'update.retryRecovery'
} as const

type UpdateAction = keyof typeof updateOperations

function formatProgress(downloaded?: number, total?: number): string {
  if (!downloaded || downloaded <= 0) {
    return ''
  }
  const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (total && total > 0) {
    const pct = Math.min(100, Math.round((downloaded / total) * 100))
    return `${pct}% (${mb(downloaded)} / ${mb(total)})`
  }
  return mb(downloaded)
}

export function DesktopUpdateSection() {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const useDesktopUpdater = selfHosted && hasMygo()
  const [state, setState, retryStatus] = useMygoUpdateState(useDesktopUpdater)
  const [busy, setBusy] = useState<UpdateAction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  if (!useDesktopUpdater) {
    return null
  }
  if (!state) {
    return (
      <SettingsGroup title={t('web.mygo.updatesTitle', 'Desktop updates & recovery')}>
        <SettingsRow
          label={
            state === null
              ? t('web.mygo.unavailable', 'Check unavailable')
              : t('web.mygo.checking', 'Checking…')
          }
          control={
            state === null ? (
              <Button size="sm" variant="outline" onClick={retryStatus}>
                {t('common.retry', 'Retry')}
              </Button>
            ) : null
          }
        />
      </SettingsGroup>
    )
  }

  function runUpdate(action: UpdateAction) {
    setBusy(action)
    setActionError(null)
    return runWithFinally(
      async () => {
        try {
          setState(await invokeMygo<DesktopUpdateState>(updateOperations[action]))
        } catch (error) {
          if (isMygoUpdateCancelled(error)) {
            return
          }
          if (error instanceof Error) {
            setActionError(error.message)
          } else if (action === 'check') {
            setActionError(t('web.mygo.updateCheckFailed', 'Update check failed'))
          } else if (action === 'install') {
            setActionError(t('web.mygo.updateInstallFailed', 'Update installation failed'))
          } else {
            setActionError(t('web.mygo.recoveryVerifyFailed', 'Recovery verification failed'))
          }
        }
      },
      () => setBusy(null)
    )
  }

  const progressText = formatProgress(state.downloaded, state.total)
  const progressPercent =
    state.total && state.total > 0 && state.downloaded && state.downloaded > 0
      ? Math.min(100, Math.max(0, Math.round((state.downloaded / state.total) * 100)))
      : 0
  const statusLine = (() => {
    if (state.previousBundlePending) {
      return t('web.mygo.recoveryPending', 'Post-update verification pending')
    }
    if (!state.enabled) {
      return t('web.mygo.updateOffline', 'Signed update feed is disabled for this build.')
    }
    if (state.phase === 'checking') {
      return t('web.mygo.updateChecking', 'Checking signed update feed…')
    }
    if (state.phase === 'downloading') {
      return progressText
        ? t('web.mygo.updateDownloadingProgress', 'Downloading update: {{progress}}', {
            progress: progressText
          })
        : t('web.mygo.updateDownloading', 'Downloading and verifying update…')
    }
    if (state.phase === 'installing') {
      return t('web.mygo.updateInstalling', 'Creating profile snapshot and preparing restart…')
    }
    if (state.phase === 'available' && state.availableVersion) {
      return t('web.mygo.updateAvailable', 'Version {{version}} is ready to install.', {
        version: state.availableVersion
      })
    }
    if (state.phase === 'up-to-date') {
      return t('web.mygo.updateUpToDate', 'Mygorca is up to date.')
    }
    if (state.phase === 'error' && state.lastError) {
      return state.lastError
    }
    return t('web.mygo.updateIdle', 'Automatic background check runs periodically when enabled.')
  })()

  return (
    <SettingsGroup
      title={t('web.mygo.updatesTitle', 'Desktop updates & recovery')}
      description={t(
        'web.mygo.updatesDescription',
        'Signed self-hosted desktop updates with pre-install profile snapshots and post-update verification.'
      )}
    >
      <SettingsRow
        label={t('web.mygo.currentVersion', 'Current version')}
        description={
          state.upstreamTag
            ? t('web.mygo.currentVersionUpstream', 'v{{version}} · Upstream {{tag}}', {
                version: state.currentVersion,
                tag: state.upstreamTag
              })
            : `v${state.currentVersion}`
        }
        note={
          <div className="space-y-1 text-settings-detail text-muted-foreground">
            <p>{statusLine}</p>
            {state.phase === 'downloading' && (
              <Progress
                value={progressPercent}
                className="h-1.5 max-w-xs"
                aria-label={t(
                  'web.mygo.updateDownloadingProgress',
                  'Downloading update: {{progress}}',
                  {
                    progress: progressText
                  }
                )}
              />
            )}
            {state.phase === 'installing' && (
              <div
                role="progressbar"
                aria-busy="true"
                aria-label={t(
                  'web.mygo.updateInstalling',
                  'Creating profile snapshot and preparing restart…'
                )}
                className="h-1.5 max-w-xs overflow-hidden rounded-full bg-primary/20"
              >
                <div className="h-full w-1/3 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
              </div>
            )}
            {state.checkedAt && (
              <p>
                {t('web.mygo.lastChecked', 'Last checked: {{time}}', {
                  time: new Date(state.checkedAt).toLocaleString(intlLocale)
                })}
              </p>
            )}
            {actionError && <p className="text-destructive">{actionError}</p>}
          </div>
        }
        control={
          <div className="flex items-center gap-2">
            {state.enabled && !state.previousBundlePending && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null || isMygoUpdateBusy(state)}
                onClick={() => void runUpdate('check')}
              >
                {busy === 'check' || state.phase === 'checking'
                  ? t('web.mygo.checking', 'Checking…')
                  : t('web.mygo.checkUpdates', 'Check for updates')}
              </Button>
            )}
            {state.enabled &&
              state.phase !== 'error' &&
              state.availableVersion &&
              !state.previousBundlePending && (
                <Button
                  size="sm"
                  disabled={busy !== null || isMygoUpdateBusy(state)}
                  onClick={() => void runUpdate('install')}
                >
                  {t('web.mygo.installUpdate', 'Install {{version}}', {
                    version: state.availableVersion
                  })}
                </Button>
              )}
          </div>
        }
      />

      {state.previousBundlePending && (
        <SettingsRow
          label={t('web.mygo.recoveryPending', 'Post-update verification pending')}
          description={t(
            'web.mygo.recoveryHint',
            'The previous application bundle is kept until local pairing, terminal echo, and all paired Relay hosts verify cleanly. Further updates are paused until verification succeeds.'
          )}
          note={
            state.recoveryError ? (
              <p className="text-settings-detail text-destructive">{state.recoveryError}</p>
            ) : undefined
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void runUpdate('recovery')}
            >
              {busy === 'recovery'
                ? t('web.mygo.retrying', 'Verifying…')
                : t('web.mygo.retryRecovery', 'Retry verification')}
            </Button>
          }
        />
      )}
    </SettingsGroup>
  )
}
