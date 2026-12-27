import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'
import {
  getWebCliInfo,
  type MygoCliRegistration
} from '@/web/preload-api/host-capabilities/web-cli-api'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

export function WebCliSection() {
  const t = useTranslate()
  const { commandName: command, detail, checkRegistration } = getWebCliInfo()
  const [status, setStatus] = useState<MygoCliRegistration | null>(null)
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    2500,
    'text-xs text-muted-foreground'
  )

  useEffect(() => {
    if (!checkRegistration) {
      return
    }
    let active = true
    const timer = window.setTimeout(() => setStatus(null), 200)
    void checkRegistration().then((next) => {
      if (!active) {
        return
      }
      window.clearTimeout(timer)
      setStatus(next)
      setBusy(false)
      if (revision > 0) {
        announce(
          next === 'unavailable'
            ? translate('web.mygo.unavailable', 'Check unavailable')
            : translate('web.mygo.refreshed', 'Refreshed')
        )
      }
    })
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [announce, checkRegistration, revision])

  const description = {
    installed: t(
      'web.mygo.cliInstalled',
      'Installed at ~/.local/bin/{{command}} on this Mac. Make sure ~/.local/bin is on your shell PATH.',
      { command }
    ),
    not_installed: t(
      'web.mygo.cliNotInstalled',
      "No {{command}} in ~/.local/bin on this Mac. Choose Host → Install '{{command}}' CLI… to install it.",
      { command }
    ),
    conflict: t(
      'web.mygo.cliConflict',
      'Another file or link occupies ~/.local/bin/{{command}} on this Mac. Check it before installing.',
      { command }
    ),
    unavailable: t(
      'web.mygo.cliUnavailable',
      'Could not verify the CLI installation on this Mac. Try again later.'
    )
  }
  const refreshLabel = t('auto.components.settings.CliSection.52e640f3a0', 'Refresh CLI status')
  return (
    <div data-settings-section="cli">
      <SettingsGroup title={t('settings.general.cli.title', 'Command line')}>
        <SettingsRow
          label={t('settings.general.cli.otherTerminals', '{{command}} in other terminals', {
            command
          })}
          description={
            checkRegistration ? (
              <span role="status">
                {status ? description[status] : t('web.mygo.checking', 'Checking…')}
              </span>
            ) : (
              formatCliUserFacingDetail(detail)
            )
          }
          control={
            checkRegistration && (
              <div className="flex items-center gap-2">
                {statusRegion}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={busy}
                      aria-busy={busy}
                      aria-label={refreshLabel}
                      onClick={() => {
                        clear()
                        setBusy(true)
                        refresh((n) => n + 1)
                      }}
                    >
                      {status ? (
                        <RefreshCw className="size-3.5" />
                      ) : (
                        <LoadingSpinner className="size-3.5" />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {refreshLabel}
                  </TooltipContent>
                </Tooltip>
              </div>
            )
          }
        />
      </SettingsGroup>
    </div>
  )
}
