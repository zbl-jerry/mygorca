import { structuralValuesEqualIgnoringUndefined } from '../../../../../shared/collections/structural-value-equality'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  MAX_TERMINAL_CUSTOM_THEMES,
  normalizeTerminalCustomThemes,
  type TerminalCustomTheme
} from '../../../../../shared/terminal-themes/terminal-custom-themes'
import { withImportedTerminalColorOverrides } from '../../../../../shared/terminal-themes/terminal-theme-selection'
import type { TerminalConfigImportPreview } from '../../../../../shared/terminal/appearance/terminal-config-import-preview'

function emptyLike(value: unknown): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? {} : undefined
}

function diffAgainstLocalSettings(
  current: GlobalSettings,
  patch: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const currentValues = new Map<string, unknown>(Object.entries(current))
  return Object.fromEntries(
    Object.entries(patch).filter(
      ([key, value]) =>
        value !== undefined &&
        !structuralValuesEqualIgnoringUndefined(currentValues.get(key) ?? emptyLike(value), value)
    )
  )
}

function mergeImportedCustomThemes(
  existingRaw: unknown,
  incomingRaw: unknown
): TerminalCustomTheme[] {
  const existing = normalizeTerminalCustomThemes(existingRaw)
  const incoming = normalizeTerminalCustomThemes(incomingRaw)
  const incomingById = new Map<string, TerminalCustomTheme>()
  for (const theme of incoming) {
    incomingById.set(theme.id, theme)
  }
  const existingIds = new Set(existing.map((theme) => theme.id))
  const updated = existing.map((theme) => {
    const next = incomingById.get(theme.id)
    if (!next) {
      return theme
    }
    return theme.name === next.name &&
      structuralValuesEqualIgnoringUndefined(theme.terminal, next.terminal)
      ? theme
      : next
  })
  const added = incoming.filter((theme) => !existingIds.has(theme.id))
  return normalizeTerminalCustomThemes([...updated, ...added].slice(0, MAX_TERMINAL_CUSTOM_THEMES))
}

/**
 * Reconciles a host-computed Ghostty/Kitty import preview against localStorage settings on Web/MyGo,
 * preserving previously imported custom themes and dropping no-op changes.
 */
export function reconcileWebTerminalConfigImportPreview(
  preview: TerminalConfigImportPreview,
  localSettings: GlobalSettings,
  shouldUseDarkColors: boolean
): TerminalConfigImportPreview {
  if (!preview.found || preview.canceled) {
    return preview
  }
  const mergedDiff: Partial<GlobalSettings> = { ...preview.diff }
  if (mergedDiff.terminalCustomThemes !== undefined) {
    mergedDiff.terminalCustomThemes = mergeImportedCustomThemes(
      localSettings.terminalCustomThemes,
      mergedDiff.terminalCustomThemes
    )
  }
  if (preview.terminalThemes) {
    return {
      ...preview,
      diff: diffAgainstLocalSettings(localSettings, mergedDiff)
    }
  }
  const { terminalColorOverrides, ...rest } = mergedDiff
  const diff = diffAgainstLocalSettings(localSettings, rest)
  if (terminalColorOverrides !== undefined) {
    const slotPatch = withImportedTerminalColorOverrides(
      localSettings,
      { terminalColorOverrides },
      shouldUseDarkColors
    )
    if (Object.keys(diffAgainstLocalSettings(localSettings, slotPatch)).length > 0) {
      diff.terminalColorOverrides = terminalColorOverrides
    }
  }
  return { ...preview, diff }
}
