import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getMygoLocalEnvironmentId } from '@/runtime/hosts/mygo-local-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'

export function useSettingsHost() {
  const t = useTranslate()
  const hosts = useAppStoreKey('runtimeEnvironments')
  const localId = getMygoLocalEnvironmentId(hosts)
  const primary = getActiveWebEnvironmentOrNull()?.id ?? localId
  const [choice, choose] = useState<string>()
  const host = choice ?? primary
  const options = hosts.filter((h) => h.id !== primary).map((h) => ({ id: h.id, label: h.name }))
  if (primary) {
    options.unshift({
      id: primary,
      label:
        primary === localId
          ? translateLocalExecutionHostLabel(undefined, t)
          : t('web.mygo.servingHost', 'Connected server')
    })
  }
  const picker =
    options.length > 0 && (options.length > 1 || !primary || host !== primary)
      ? {
          value: host ?? '',
          onChange: choose,
          options,
          placeholder: t('web.mygo.unavailable', 'Check unavailable')
        }
      : null
  return { host, picker }
}
