import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  CUSTOM_APP_ICON_MAX_BYTES,
  CUSTOM_APP_ICON_MAX_SIDE,
  CUSTOM_APP_ICON_MIN_SIDE,
  type CustomAppIconImportResult
} from '../../../shared/app-lifecycle/identity/app-icon'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

function getCustomAppIconPath(): string {
  return join(getCanonicalUserDataPath(), 'app-icon', 'custom.png')
}

function detectMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'image/jpeg'
  }
  return null
}

function toDataUrl(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

export async function importCustomAppIconHeadless(
  sourcePath: string
): Promise<CustomAppIconImportResult> {
  const sourceStat = await stat(sourcePath).catch(() => null)
  if (!sourceStat?.isFile()) {
    return { ok: false, code: 'unreadable' }
  }
  if (sourceStat.size > CUSTOM_APP_ICON_MAX_BYTES) {
    return { ok: false, code: 'tooLarge' }
  }
  const bytes = await readFile(sourcePath).catch(() => null)
  if (!bytes) {
    return { ok: false, code: 'unreadable' }
  }
  const mime = detectMime(bytes)
  if (!mime) {
    return { ok: false, code: 'unsupportedFormat' }
  }
  const dimensions = readRasterImageDimensions(bytes)
  if (!dimensions) {
    return { ok: false, code: 'undecodable' }
  }
  if (dimensions.width !== dimensions.height) {
    return { ok: false, code: 'notSquare' }
  }
  if (dimensions.width < CUSTOM_APP_ICON_MIN_SIDE) {
    return { ok: false, code: 'tooSmall' }
  }
  if (dimensions.width > CUSTOM_APP_ICON_MAX_SIDE) {
    return { ok: false, code: 'tooBig' }
  }
  const destination = getCustomAppIconPath()
  const staging = `${destination}.tmp`
  try {
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(staging, bytes)
    await rename(staging, destination)
  } catch (error) {
    console.warn('[app-icon] failed to save custom app icon:', error)
    await rm(staging, { force: true }).catch(() => {})
    return { ok: false, code: 'saveFailed' }
  }
  return { ok: true, previewDataUrl: toDataUrl(bytes, mime) }
}

export async function readCustomAppIconPreviewHeadless(): Promise<string | null> {
  const bytes = await readFile(getCustomAppIconPath()).catch(() => null)
  if (!bytes) {
    return null
  }
  const mime = detectMime(bytes)
  return mime ? toDataUrl(bytes, mime) : null
}

export async function removeCustomAppIconHeadless(): Promise<void> {
  await rm(getCustomAppIconPath(), { force: true })
}
