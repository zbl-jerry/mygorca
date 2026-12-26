import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo, invokeMygo } from '@/web/preload-api/mygo'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type DesktopUpdateState = {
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
  const [state, setState] = useState<DesktopUpdateState | null>(null)
  const [busy, setBusy] = useState<'check' | 'install' | 'recovery' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (!selfHosted || !hasMygo()) {
      return
    }
    let active = true
    void invokeMygo<DesktopUpdateState>('update.status')
      .then((next) => {
        if (active) {
          setState(next)
        }
      })
      .catch(() => {
        if (active) {
          setState(null)
        }
      })
    const onUpdateState = (event: Event) => {
      const detail = (event as CustomEvent<DesktopUpdateState>).detail
      if (detail && typeof detail === 'object') {
        setState(detail)
      }
    }
    window.addEventListener('mygorca-update-state', onUpdateState)
    return () => {
      active = false
      window.removeEventListener('mygorca-update-state', onUpdateState)
    }
  }, [])

  if (!selfHosted || !hasMygo() || !state) {
    return null
  }

  const runCheck = async () => {
    setBusy('check')
    setActionError(null)
    try {
      const next = await invokeMygo<DesktopUpdateState>('update.check')
      setState(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Update check failed')
    } finally {
      setBusy(null)
    }
  }

  const runInstall = async () => {
    setBusy('install')
    setActionError(null)
    try {
      const next = await invokeMygo<DesktopUpdateState>('update.install')
      setState(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Update installation failed')
    } finally {
      setBusy(null)
    }
  }

  const runRetryRecovery = async () => {
    setBusy('recovery')
    setActionError(null)
    try {
      const next = await invokeMygo<DesktopUpdateState>('update.retryRecovery')
      setState(next)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Recovery verification failed')
    } finally {
      setBusy(null)
    }
  }

  const progressText = formatProgress(state.downloaded, state.total)
  const statusLine = (() => {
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
            ? `v${state.currentVersion} · Upstream ${state.upstreamTag}`
            : `v${state.currentVersion}`
        }
        note={
          <div className="space-y-1 text-settings-detail text-muted-foreground">
            <p>{statusLine}</p>
            {state.checkedAt && (
              <p>
                {t('web.mygo.lastChecked', 'Last checked: {{time}}', {
                  time: new Date(state.checkedAt).toLocaleString()
                })}
              </p>
            )}
            {actionError && <p className="text-destructive">{actionError}</p>}
          </div>
        }
        control={
          <div className="flex items-center gap-2">
            {state.enabled && (
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busy !== null ||
                  state.phase === 'checking' ||
                  state.phase === 'downloading' ||
                  state.phase === 'installing'
                }
                onClick={() => void runCheck()}
              >
                {busy === 'check' || state.phase === 'checking'
                  ? t('web.mygo.checking', 'Checking…')
                  : t('web.mygo.checkUpdates', 'Check for updates')}
              </Button>
            )}
            {state.enabled && state.availableVersion && !state.previousBundlePending && (
              <Button
                size="sm"
                disabled={
                  busy !== null || state.phase === 'downloading' || state.phase === 'installing'
                }
                onClick={() => void runInstall()}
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
              onClick={() => void runRetryRecovery()}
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
