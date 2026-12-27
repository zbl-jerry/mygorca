import type { PreloadApi } from '../../../../../preload/api-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { legacyMatchTerminalSidebarWrite } from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../../../../shared/app-lifecycle/computer-awake-mode'
import { normalizeTerminalCursorStyleDefault } from '../../../../../shared/terminal/appearance/terminal-cursor-style-settings'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import {
  isPerfNoticeOff,
  withPerfNoticeOff
} from '../../../../../shared/perf-notices/perf-notice-settings'
import {
  applyPRBotAuthorOverride,
  normalizePRBotAuthorOverrides
} from '../../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { mergeSettings, stripRetiredWebChatSettings } from './web-preference-normalization'
import { takeMygoHostUpdates } from './web-mygo-host-settings'
import { reconcileWebTerminalConfigImportPreview } from './web-terminal-import-preview'

async function previewWebTerminalConfigImport(
  method: 'settings.previewGhosttyImport' | 'settings.previewKittyImport',
  source: TerminalConfigImportSource
): Promise<TerminalConfigImportPreview> {
  const shouldUseDarkColors =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  let preview: TerminalConfigImportPreview
  if (source.kind === 'chooseFile') {
    if (!hasMygo()) {
      return { found: false, canceled: true, diff: {}, unsupportedKeys: [] }
    }
    const filePath = await invokeMygo<string | null>('pick.file')
    if (!filePath) {
      return { found: false, canceled: true, diff: {}, unsupportedKeys: [] }
    }
    preview = await callRuntimeResult<TerminalConfigImportPreview>(method, {
      kind: 'chooseFile',
      filePath,
      shouldUseDarkColors
    })
  } else {
    preview = await callRuntimeResult<TerminalConfigImportPreview>(method, {
      kind: 'auto',
      shouldUseDarkColors
    })
  }
  return reconcileWebTerminalConfigImportPreview(preview, getStoredSettings(), shouldUseDarkColors)
}
import {
  getRuntimeBackedStoredSettings,
  getStoredSettings,
  settleRuntimeSettings,
  settingsForActiveVisibilityOwner,
  syncRuntimeBackedSettings,
  writeStoredSettings,
  type WebSettingsApi
} from './web-preferences-store'

import type {
  TerminalConfigImportPreview,
  TerminalConfigImportSource
} from '../../../../../shared/terminal/appearance/terminal-config-import-preview'
import type {
  WarpThemeImportPreview,
  WarpThemeImportSource
} from '../../../../../shared/terminal-themes/terminal-custom-themes'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { hasMygo, invokeMygo, syncMygoWindowMaterial } from '../mygo'
import {
  requireActiveEnvironmentOrNull,
  resolveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe, readJson, SETTINGS_STORAGE_KEY, writeJson } from '../web-storage'

export function createWebSettingsApi(): Pick<Partial<PreloadApi>, 'agentAwake'> & {
  settings: Partial<WebSettingsApi>
} {
  const settingsListeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  return {
    settings: {
      get: async () => {
        const settings = await getRuntimeBackedStoredSettings()
        syncMygoWindowMaterial(settings)
        return settings
      },
      // Why: localStorage-backed settings are synchronous, so the pre-hydration kill-switch read works the same as desktop.
      getSync: () => settingsForActiveVisibilityOwner(getStoredSettings()),
      setPerfNoticeOff: async ({ id, off }) => {
        const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
        if (isPerfNoticeOff(stored, id) !== off) {
          const updates = { perfNoticesOff: withPerfNoticeOff(stored, id, off) }
          writeJson(SETTINGS_STORAGE_KEY, { ...stored, ...updates })
          for (const listener of settingsListeners) {
            listener(updates)
          }
        }
      },
      set: async (updates) => {
        const sanitizedUpdates = stripRetiredWebChatSettings(updates)
        const runtimeEnvironment = requireActiveEnvironmentOrNull()
        delete sanitizedUpdates.activeRuntimeEnvironmentId
        if (
          'worktreeVisibilityDefaults' in sanitizedUpdates &&
          runtimeEnvironment &&
          runtimeEnvironment.id !== webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId
        ) {
          delete sanitizedUpdates.worktreeVisibilityDefaults
        }
        // Why: a host older than v2 can't store it and keeps drawing v1, so the choice can't stick.
        if (
          runtimeEnvironment &&
          runtimeEnvironment.id !== webRuntimeState.worktreeCardV2RuntimeEnvironmentId
        ) {
          delete sanitizedUpdates.experimentalWorktreeCardV2
        }
        if ('worktreeVisibilityDefaults' in sanitizedUpdates) {
          sanitizedUpdates.worktreeVisibilityDefaults = {
            ...settingsForActiveVisibilityOwner(getStoredSettings()).worktreeVisibilityDefaults,
            ...sanitizedUpdates.worktreeVisibilityDefaults
          }
        }
        if ('computerAwakeMode' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            computerAwakeSettingsForMode(
              normalizeComputerAwakeMode(
                sanitizedUpdates.computerAwakeMode,
                sanitizedUpdates.keepComputerAwakeWhileAgentsRun
              )
            )
          )
        } else if ('keepComputerAwakeWhileAgentsRun' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            computerAwakeSettingsForMode(
              sanitizedUpdates.keepComputerAwakeWhileAgentsRun ? 'auto' : 'off'
            )
          )
        }
        if ('autoRenameBranchFromWorkDefaultedOn' in sanitizedUpdates) {
          sanitizedUpdates.autoRenameBranchFromWorkDefaultedOn = true
        }
        if ('terminalCursorStyle' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            normalizeTerminalCursorStyleDefault(
              { terminalCursorStyle: sanitizedUpdates.terminalCursorStyle },
              { preserveExplicitValue: true }
            )
          )
        }
        if ('defaultWorktreeHostId' in sanitizedUpdates) {
          sanitizedUpdates.defaultWorktreeHostId = normalizeDefaultWorktreeHostId(
            sanitizedUpdates.defaultWorktreeHostId
          )
        }
        const stored = getStoredSettings()
        Object.assign(sanitizedUpdates, legacyMatchTerminalSidebarWrite(stored, sanitizedUpdates))
        const localUpdates = { ...sanitizedUpdates }
        const mygoHostUpdates = takeMygoHostUpdates(localUpdates, stored, !!runtimeEnvironment)
        delete localUpdates.nativeChatAutoContinueAfterUsageLimit
        if (runtimeEnvironment) {
          delete localUpdates.worktreeVisibilityDefaults
          delete localUpdates.workspaceDir
          delete localUpdates.nestWorkspaces
        }
        const next = mergeSettings(stored, localUpdates, {
          preserveAutoRenameBranchFromWorkUpdate: 'autoRenameBranchFromWork' in sanitizedUpdates
        })
        writeStoredSettings(next)
        syncMygoWindowMaterial(next)
        return settingsForActiveVisibilityOwner(
          await syncRuntimeBackedSettings(sanitizedUpdates, mygoHostUpdates)
        )
      },
      setActiveRuntimeEnvironmentPreference: async ({ environmentId }) => {
        const requestedEnvironmentId = environmentId?.trim() || null
        const activeRuntimeEnvironmentId = requestedEnvironmentId
          ? resolveEnvironment(requestedEnvironmentId).id
          : null
        const next = mergeSettings(getStoredSettings(), {
          activeRuntimeEnvironmentId
        })
        writeStoredSettings(next, activeRuntimeEnvironmentId)
        return settingsForActiveVisibilityOwner(next)
      },
      updatePRBotAuthorOverride: async (args) => {
        if (requireActiveEnvironmentOrNull()) {
          // Why: don't report a successful mark the authoritative runtime failed to persist and will later overwrite.
          const result = await callRuntimeResult<{ settings: Partial<GlobalSettings> }>(
            'settings.updatePRBotAuthorOverride',
            args,
            15_000
          )
          return settleRuntimeSettings({
            prBotAuthorOverrides: normalizePRBotAuthorOverrides(
              result.settings.prBotAuthorOverrides
            )
          })
        }
        return settleRuntimeSettings({
          prBotAuthorOverrides: applyPRBotAuthorOverride(
            getStoredSettings().prBotAuthorOverrides,
            args.author,
            args.isBot
          )
        })
      },
      getAgentHookRows: async (agents) => {
        if (!requireActiveEnvironmentOrNull()) {
          return []
        }
        try {
          const result = await callRuntimeResult<{
            rows?: Awaited<ReturnType<NonNullable<PreloadApi['settings']['getAgentHookRows']>>>
          }>('settings.getAgentHookRows', { agents })
          return Array.isArray(result?.rows) ? result.rows : []
        } catch {
          return []
        }
      },
      setAgentHookEnabled: async (args) => {
        if (!requireActiveEnvironmentOrNull()) {
          return []
        }
        const result = await callRuntimeResult<{
          failed?: Awaited<ReturnType<NonNullable<PreloadApi['settings']['setAgentHookEnabled']>>>
        }>('settings.setAgentHookEnabled', args)
        return Array.isArray(result?.failed) ? result.failed : []
      },
      onAgentHooksChanged: () => noopUnsubscribe,
      onAgentHookNotice: () => noopUnsubscribe,
      listFonts: async () => {
        if (!requireActiveEnvironmentOrNull()) {
          return []
        }
        try {
          const result = await callRuntimeResult<{ fonts?: string[] }>('settings.listFonts', null)
          return Array.isArray(result?.fonts) ? result.fonts : []
        } catch {
          return []
        }
      },
      previewGhosttyImport: (source: TerminalConfigImportSource = { kind: 'auto' }) =>
        previewWebTerminalConfigImport('settings.previewGhosttyImport', source),
      previewKittyImport: (source: TerminalConfigImportSource = { kind: 'auto' }) =>
        previewWebTerminalConfigImport('settings.previewKittyImport', source),
      previewWarpThemeImport: async (
        source: WarpThemeImportSource = { kind: 'auto' }
      ): Promise<WarpThemeImportPreview> => {
        if (source.kind === 'chooseFile') {
          if (!hasMygo()) {
            return { found: false, canceled: true, themes: [], skippedFiles: [] }
          }
          const filePath = await invokeMygo<string | null>('pick.file')
          if (!filePath) {
            return { found: false, canceled: true, themes: [], skippedFiles: [] }
          }
          return callRuntimeResult<WarpThemeImportPreview>('settings.previewWarpThemeImport', {
            kind: 'chooseFile',
            filePath
          })
        }
        if (source.kind === 'chooseFolder') {
          if (!hasMygo()) {
            return { found: false, canceled: true, themes: [], skippedFiles: [] }
          }
          const folderPath = await invokeMygo<string | null>('pick.directory')
          if (!folderPath) {
            return { found: false, canceled: true, themes: [], skippedFiles: [] }
          }
          return callRuntimeResult<WarpThemeImportPreview>('settings.previewWarpThemeImport', {
            kind: 'chooseFolder',
            folderPath
          })
        }
        return callRuntimeResult<WarpThemeImportPreview>('settings.previewWarpThemeImport', {
          kind: 'auto'
        })
      },
      onChanged: (listener) => {
        settingsListeners.add(listener)
        return () => settingsListeners.delete(listener)
      }
    },
    agentAwake: {
      getStatus: async () => {
        const settings = getStoredSettings()
        return {
          mode: normalizeComputerAwakeMode(
            settings.computerAwakeMode,
            settings.keepComputerAwakeWhileAgentsRun
          ),
          active: false
        }
      },
      needsScreenOn: async () => false,
      onChanged: () => noopUnsubscribe
    }
  }
}
