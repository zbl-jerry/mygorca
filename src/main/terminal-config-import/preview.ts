import path from 'node:path'
import type { WebContents } from 'electron'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { TerminalConfigImportPreview } from '../../shared/terminal/appearance/terminal-config-import-preview'
import type { Store } from '../persistence/loading-store/store'
import { withImportedTerminalColorOverrides } from '../../shared/terminal-themes/terminal-theme-selection'
import { validateImportSource } from '../configuration-import/import-source-validation'
import { translateMain } from '../i18n/main-i18n'
import { settingsChanges } from './settings-changes'

const IMPORT_SOURCE_KINDS = ['auto', 'chooseFile'] as const

export type TerminalConfigImportOptions = {
  /** Pre-selected config file path (used by headless/MyGo desktop hosts without Electron dialogs). */
  filePath?: string
  /** Native file picker callback (injected by Electron main IPC). */
  chooseFile?: (title: string) => Promise<string | null>
  /** Caller-reported dark mode preference. */
  shouldUseDarkColors?: boolean
}

export type LoadedTerminalConfig<Config> = {
  config: Config
  /** Files that were read, in load order; empty when none could be read. */
  readPaths: string[]
  firstError: string | null
}

export type TerminalConfigMapping = Pick<
  TerminalConfigImportPreview,
  'diff' | 'unsupportedKeys' | 'terminalThemes'
>

export type TerminalConfigMappingContext = {
  currentSettings: GlobalSettings
  /** Directory of a file the user picked, for resolving theme files beside it. */
  pickedConfigDir?: string
}

/** One terminal app's half of the shared discover → parse → map → preview pipeline. */
export type TerminalConfigImporter<Config> = {
  appName: string
  pickerTitle: () => string
  discover: () => Promise<string[]>
  load: (configPaths: string[]) => Promise<LoadedTerminalConfig<Config>>
  map: (config: Config, context: TerminalConfigMappingContext) => Promise<TerminalConfigMapping>
}

export async function previewTerminalConfigImport<Config>(
  importer: TerminalConfigImporter<Config>,
  store: Pick<Store, 'getSettings'>,
  source: unknown = { kind: 'auto' },
  _webContents?: WebContents,
  options?: TerminalConfigImportOptions
): Promise<TerminalConfigImportPreview> {
  const validatedSource = validateImportSource(source, IMPORT_SOURCE_KINDS)
  if (!validatedSource) {
    return {
      found: false,
      diff: {},
      unsupportedKeys: [],
      error: translateMain(
        'settings.terminalImport.errors.invalidSource',
        'Invalid {{appName}} import source.',
        { appName: importer.appName }
      )
    }
  }

  let pickedConfigDir: string | undefined
  let configPaths: string[]
  if (validatedSource.kind === 'chooseFile') {
    const preselected = options?.filePath?.trim() || null
    const picked =
      preselected ?? (options?.chooseFile ? await options.chooseFile(importer.pickerTitle()) : null)
    if (picked === null) {
      return { found: false, canceled: true, diff: {}, unsupportedKeys: [] }
    }
    pickedConfigDir = path.dirname(picked)
    configPaths = [picked]
  } else {
    configPaths = await importer.discover()
  }
  if (configPaths.length === 0) {
    return { found: false, diff: {}, unsupportedKeys: [] }
  }

  const { config, readPaths, firstError } = await importer.load(configPaths)
  if (readPaths.length === 0) {
    return {
      found: false,
      diff: {},
      unsupportedKeys: [],
      error:
        firstError ??
        translateMain('settings.terminalImport.errors.readConfigFallback', 'Could not read config')
    }
  }

  const currentSettings = store.getSettings()
  const { diff, unsupportedKeys, terminalThemes } = await importer.map(config, {
    currentSettings,
    pickedConfigDir
  })
  const shouldUseDarkColors = Boolean(options?.shouldUseDarkColors)
  return {
    found: true,
    configPath: readPaths[0],
    configPaths: readPaths,
    diff: terminalThemes
      ? settingsChanges(currentSettings, diff)
      : importedPaletteChanges(currentSettings, diff, shouldUseDarkColors),
    unsupportedKeys,
    ...(terminalThemes ? { terminalThemes } : {})
  }
}

// The apply picks the color slot, so the raw palette is kept only when it changes the slot it would land in now.
function importedPaletteChanges(
  currentSettings: GlobalSettings,
  diff: Partial<GlobalSettings>,
  shouldUseDarkColors: boolean
): Partial<GlobalSettings> {
  const { terminalColorOverrides: imported, ...rest } = diff
  const changes = settingsChanges(currentSettings, rest)
  if (!imported) {
    return changes
  }
  const slotted = withImportedTerminalColorOverrides(currentSettings, diff, shouldUseDarkColors)
  const changesSlot = Object.keys(settingsChanges(currentSettings, slotted)).some(
    (key) => !(key in changes)
  )
  return changesSlot ? { ...changes, terminalColorOverrides: imported } : changes
}
