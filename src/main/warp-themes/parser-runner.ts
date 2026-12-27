import { access } from 'node:fs/promises'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  parseWarpThemeYaml,
  type ParsedWarpThemeResult,
  type ParseWarpThemeOptions
} from './parser'

export const WARP_THEME_PARSE_TIMEOUT_MS = 1_000

type ParseWarpThemeTimeoutOptions = {
  timeoutMs?: number
}

function getParserWorkerPath(): string {
  return resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'warp-theme-parser-worker.js'
  )
}

function isParsedWarpThemeResult(value: unknown): value is ParsedWarpThemeResult {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Record<string, unknown>
  return record.ok === true || record.ok === false
}

export async function parseWarpThemeYamlWithTimeout(
  content: string,
  fileLabel: string,
  options: ParseWarpThemeOptions = {},
  timeoutOptions: ParseWarpThemeTimeoutOptions = {}
): Promise<ParsedWarpThemeResult> {
  const workerPath = getParserWorkerPath()
  const hasWorker = await access(workerPath).then(
    () => true,
    () => false
  )
  // Headless orcad bundles omit the Electron worker script; parse in-process with its built-in budget.
  if (!hasWorker) {
    return parseWarpThemeYaml(content, fileLabel, options)
  }
  return new Promise((resolve) => {
    const worker = spawnWorkerThread(workerPath, {
      name: 'orca-warp-theme-parser',
      workerData: { content, fileLabel, options }
    })
    let settled = false
    // Preview callers may shorten but never extend untrusted-input parse budgets.
    const timeoutMs = Math.max(
      0,
      Math.min(WARP_THEME_PARSE_TIMEOUT_MS, timeoutOptions.timeoutMs ?? WARP_THEME_PARSE_TIMEOUT_MS)
    )
    const timeout = setTimeout(() => {
      settle({ ok: false, reason: 'Theme file took too long to parse.' })
      void worker.terminate()
    }, timeoutMs)
    timeout.unref?.()

    function settle(result: ParsedWarpThemeResult): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      worker.removeAllListeners()
      resolve(result)
    }

    worker.once('message', (message: unknown) => {
      settle(
        isParsedWarpThemeResult(message)
          ? message
          : { ok: false, reason: 'Theme parser returned an invalid result.' }
      )
    })
    worker.once('error', () => {
      settle({ ok: false, reason: 'Invalid YAML' })
    })
    worker.once('exit', (code) => {
      if (code !== 0) {
        settle({ ok: false, reason: 'Theme parser exited before returning a result.' })
      }
    })
  })
}
