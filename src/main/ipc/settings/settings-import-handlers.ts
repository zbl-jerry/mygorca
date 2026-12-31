import { ipcMain, nativeTheme } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { previewGhosttyImport } from '../../ghostty/index'
import { previewKittyImport } from '../../kitty/index'
import { chooseTerminalConfigFile } from '../../terminal-config-import/choose-config-file'
import { previewWarpThemeImport } from '../../warp-themes/index'
import {
  chooseManualWarpThemeFiles,
  chooseManualWarpThemeFolderPath
} from '../../warp-themes/manual-warp-theme-files'

// Omitted sources fall back to each importer's auto-discovery default.
export function registerSettingsImportHandlers(
  store: Pick<Store, 'getSettings'>,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('settings:previewGhosttyImport', (event, source?: unknown) =>
    previewGhosttyImport(store, source, event.sender, {
      chooseFile: (title) => chooseTerminalConfigFile(title, event.sender),
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors
    })
  )
  ipc.handle('settings:previewKittyImport', (event, source?: unknown) =>
    previewKittyImport(store, source, event.sender, {
      chooseFile: (title) => chooseTerminalConfigFile(title, event.sender),
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors
    })
  )
  ipc.handle('settings:previewWarpThemeImport', (event, source?: unknown) =>
    previewWarpThemeImport(store, source, event.sender, {
      chooseFiles: () => chooseManualWarpThemeFiles(event.sender),
      chooseFolder: () => chooseManualWarpThemeFolderPath(event.sender)
    })
  )
}
