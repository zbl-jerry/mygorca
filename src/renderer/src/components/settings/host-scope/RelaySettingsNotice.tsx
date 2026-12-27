import { useTranslate } from '@/i18n/use-translate'

export function RelaySettingsNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-settings-detail text-muted-foreground">
      {t(
        'components.settings.hostScope.relayReadOnly',
        'Host settings are read-only over Relay. Change them directly on the host.'
      )}
    </p>
  )
}
