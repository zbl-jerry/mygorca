import { AppIconImportParam } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  importCustomAppIconHeadless,
  readCustomAppIconPreviewHeadless,
  removeCustomAppIconHeadless
} from '../../../../window/desktop-integration/custom-app-icon-headless'
import { defineMethod, InvalidArgumentError } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export const APP_ICON_METHODS = [
  defineMethod({
    name: 'appIcon.importCustom',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AppIconImportParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import a custom app icon.')
      }
      return importCustomAppIconHeadless(params.filePath)
    }
  }),
  defineMethod({
    name: 'appIcon.readCustomPreview',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => ({ previewDataUrl: await readCustomAppIconPreviewHeadless() })
  }),
  defineMethod({
    name: 'appIcon.removeCustom',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can remove a custom app icon.')
      }
      await removeCustomAppIconHeadless()
      return { ok: true as const }
    }
  })
]
