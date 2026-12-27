import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { WebContents } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { translateMain } from '../i18n/main-i18n'

import {
  type WarpThemeImportPreview,
  type WarpThemeImportSource,
  makeCustomTerminalThemeSelection
} from '../../shared/terminal-themes/terminal-custom-themes'
import { parseWarpThemeYamlWithTimeout } from './parser-runner'
import { isYamlFile, sanitizeReadError } from './theme-file-scanner'
import {
  createPreviewOperationBudget,
  pushPreviewBudgetSkippedFile,
  type PreviewOperationBudget,
  type WarpThemePreviewOptions
} from './preview-operation-budget'
import { validateImportSource } from '../configuration-import/import-source-validation'
import { filesFromAutoDirectories } from './auto-discovered-theme-files'
import { filesFromDirectory, type ThemeSourceSelection } from './theme-source-selection'

function contentHashDiscriminator(label: string, content: string): string {
  return `${label}-${createHash('sha256').update(content).digest('hex').slice(0, 12)}`
}

export type WarpThemeImportHostOptions = WarpThemePreviewOptions & {
  filePath?: string
  folderPath?: string
  chooseFiles?: () => Promise<ThemeSourceSelection>
  chooseFolder?: () => Promise<string | null>
}

const MAX_THEME_FILE_BYTES = 1_000_000
const WARP_THEME_IMPORT_SOURCE_KINDS = ['auto', 'chooseFile', 'chooseFolder'] as const

type ThemeSourceResolution = {
  selection: ThemeSourceSelection
  budget: PreviewOperationBudget
}

async function resolveThemeSource(
  source: WarpThemeImportSource,
  _webContents?: WebContents,
  options: WarpThemeImportHostOptions = {}
): Promise<ThemeSourceResolution> {
  switch (source.kind) {
    case 'auto': {
      const budget = createPreviewOperationBudget(options)
      return { selection: await filesFromAutoDirectories(budget), budget }
    }
    case 'chooseFile': {
      const filePath = options.filePath?.trim()
      if (filePath) {
        const label = path.basename(filePath)
        const files = isYamlFile(filePath)
          ? [{ path: filePath, label, contentHashDiscriminator: true }]
          : []
        return {
          selection: {
            canceled: false,
            sourceLabel: label,
            files,
            skippedFiles: []
          },
          budget: createPreviewOperationBudget(options)
        }
      }
      const selection = options.chooseFiles
        ? await options.chooseFiles()
        : { canceled: true as const }
      return { selection, budget: createPreviewOperationBudget(options) }
    }
    case 'chooseFolder': {
      const folderPath =
        options.folderPath?.trim() || (options.chooseFolder ? await options.chooseFolder() : null)
      const budget = createPreviewOperationBudget(options)
      return {
        selection: folderPath
          ? await filesFromDirectory(folderPath, undefined, budget)
          : { canceled: true },
        budget
      }
    }
  }
}

export async function previewWarpThemeImport(
  _store: Pick<Store, 'getSettings'> | null,
  source: unknown = { kind: 'auto' },
  _webContents?: WebContents,
  options: WarpThemeImportHostOptions = {}
): Promise<WarpThemeImportPreview> {
  const validatedSource = validateImportSource(source, WARP_THEME_IMPORT_SOURCE_KINDS)
  if (!validatedSource) {
    return {
      found: false,
      themes: [],
      skippedFiles: [],
      error: translateMain(
        'settings.appearance.warpThemes.invalidSource',
        'Invalid Warp theme import source.'
      )
    }
  }

  const { selection, budget } = await resolveThemeSource(validatedSource, _webContents, options)
  if (selection.canceled) {
    return { found: false, canceled: true, themes: [], skippedFiles: [] }
  }

  const skippedFiles = [...selection.skippedFiles]
  const themes: WarpThemeImportPreview['themes'] = []
  const idCounts = new Map<string, number>()
  const importedAt = new Date().toISOString()

  for (const [index, file] of selection.files.entries()) {
    if (budget.isExpired()) {
      pushPreviewBudgetSkippedFile(
        skippedFiles,
        selection.sourceLabel,
        budget.remainingThemeFiles(index, selection.files.length)
      )
      break
    }
    let content: string
    if (file.content !== undefined) {
      content = file.content
    } else {
      try {
        const info = await stat(file.path)
        if (!info.isFile()) {
          skippedFiles.push({
            label: file.label,
            reason: translateMain('settings.appearance.warpThemes.notAFile', 'Not a file.')
          })
          continue
        }
        if (info.size > MAX_THEME_FILE_BYTES) {
          skippedFiles.push({
            label: file.label,
            reason: translateMain(
              'settings.appearance.warpThemes.fileTooLarge',
              'File is too large to import ({{size}} bytes, limit {{limit}}).',
              { size: info.size, limit: MAX_THEME_FILE_BYTES }
            )
          })
          continue
        }
        content = await readFile(file.path, 'utf-8')
      } catch {
        skippedFiles.push({
          label: file.label,
          reason: sanitizeReadError(
            translateMain('settings.appearance.warpThemes.couldNotReadFile', 'Could not read file.')
          )
        })
        continue
      }
    }
    if (budget.isExpired()) {
      pushPreviewBudgetSkippedFile(
        skippedFiles,
        selection.sourceLabel,
        budget.remainingThemeFiles(index, selection.files.length)
      )
      break
    }

    const parsed = await parseWarpThemeYamlWithTimeout(
      content,
      file.label,
      {
        idDiscriminator:
          file.idDiscriminator ||
          (file.contentHashDiscriminator
            ? contentHashDiscriminator(file.label, content)
            : file.label || file.sourceLabel || selection.sourceLabel),
        importedAt,
        sourceLabel: file.sourceLabel ?? selection.sourceLabel
      },
      {
        timeoutMs: budget.remainingMs()
      }
    )
    if (!parsed.ok) {
      skippedFiles.push({ label: file.label, reason: parsed.reason })
      continue
    }

    const count = idCounts.get(parsed.theme.id) ?? 0
    idCounts.set(parsed.theme.id, count + 1)
    if (count > 0) {
      const id = `${parsed.theme.id}-${count + 1}`
      themes.push({
        ...parsed.theme,
        id,
        selectionValue: makeCustomTerminalThemeSelection(id)
      })
      continue
    }
    themes.push(parsed.theme)
  }

  // Renderer localizes empty results; reserve errors for actual discovery failures.
  return {
    found: themes.length > 0,
    sourceLabel: selection.sourceLabel,
    themes,
    skippedFiles
  }
}
