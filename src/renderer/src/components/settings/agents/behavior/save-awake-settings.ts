import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

export function saveAwakeSettings(updates: Partial<GlobalSettings>): void {
  void appStoreActions.updateSettingsOrThrow(updates).catch(() => {
    toast.error(
      translate(
        'settings.keepAwake.saveFailed',
        'Could not save the keep-awake settings. Try again.'
      )
    )
  })
}
