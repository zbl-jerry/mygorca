import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  TerminalConfigImportPreviewParam,
  WarpThemeImportPreviewParam
} from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import { previewGhosttyImport } from '../../../../ghostty/index'
import { previewKittyImport } from '../../../../kitty/index'
import { previewWarpThemeImport } from '../../../../warp-themes/index'
import { listSystemFontFamilies } from '../../../../window/desktop-integration/system-fonts'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

function settingsStoreForImport(context: RpcContext): { getSettings: () => GlobalSettings } {
  const base = getDefaultSettings('~')
  const runtimeSettings = context.runtime.parts.host.getClientSettings()
  return {
    getSettings: (): GlobalSettings => ({
      ...base,
      ...runtimeSettings,
      sourceControlAi: base.sourceControlAi,
      voice: base.voice
    })
  }
}

export const terminalImportMethods = [
  defineMethod({
    name: 'settings.listFonts',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => ({ fonts: await listSystemFontFamilies() })
  }),
  defineMethod({
    name: 'settings.previewGhosttyImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalConfigImportPreviewParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import Ghostty settings.')
      }
      return previewGhosttyImport(
        settingsStoreForImport(context),
        { kind: params.kind },
        undefined,
        {
          filePath: params.filePath,
          shouldUseDarkColors: params.shouldUseDarkColors
        }
      )
    }
  }),
  defineMethod({
    name: 'settings.previewKittyImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalConfigImportPreviewParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import Kitty settings.')
      }
      return previewKittyImport(settingsStoreForImport(context), { kind: params.kind }, undefined, {
        filePath: params.filePath,
        shouldUseDarkColors: params.shouldUseDarkColors
      })
    }
  }),
  defineMethod({
    name: 'settings.previewWarpThemeImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WarpThemeImportPreviewParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import Warp themes.')
      }
      return previewWarpThemeImport(null, { kind: params.kind }, undefined, {
        filePath: params.filePath,
        folderPath: params.folderPath
      })
    }
  })
]
