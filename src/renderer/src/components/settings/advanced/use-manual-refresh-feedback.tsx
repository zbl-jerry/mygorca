import { useCallback, useRef, useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

// Automatic reads can supersede a click. Only the latest accepted read should settle it.
export function useManualRefreshFeedback() {
  const t = useTranslate()
  const requested = useRef(false)
  const [pending, setPending] = useState(false)
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    2500,
    'text-xs text-muted-foreground'
  )
  function begin() {
    requested.current = true
    clear()
    setPending(true)
  }
  const finish = useCallback(
    (ok: boolean) => {
      if (!requested.current) {
        return
      }
      requested.current = false
      setPending(false)
      announce(
        ok
          ? translate('web.mygo.refreshed', 'Refreshed')
          : translate('web.mygo.unavailable', 'Check unavailable')
      )
    },
    [announce]
  )
  const feedback = (
    <>
      {pending && <DelayedLoadingStatus label={t('web.mygo.checking', 'Checking…')} />}
      {statusRegion}
    </>
  )
  return { begin, finish, pending, feedback }
}
