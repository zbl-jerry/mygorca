import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, normalize, sep } from 'node:path'
import {
  CUSTOM_PET_DEFAULT_LABEL,
  PET_BUNDLE_DEFAULT_LABEL,
  PetImportError,
  type PetImportFailure
} from '../../../shared/pets/pet-import-failure-copy'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { applyCodexPetDefaults, type ResolvedPetManifest } from './pet-bundle'
import { PetManifestSchema, type PetManifest } from './pet-bundle-manifest-schema'
import { buildBundleSprite } from './pet-bundle-sprite-metadata'
import { resolveBundleSpritesheetSource } from './pet-bundle-spritesheet-source'
import { classifyFile } from './pet-image-formats'
import { capPetLabel, MAX_BYTES, MAX_MANIFEST_BYTES } from './pet-import-size-limits'
import { getPetsDir, isSafeId, resolvePetFile } from './pet-storage-paths'
import { copyFileNoFollow, isSymlink } from './pet-symlink-safe-copy'

// Known refusals return as data so the renderer can translate them by code.
export async function withPetImportFailure(
  run: () => Promise<CustomPet | null>
): Promise<CustomPet | PetImportFailure | null> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PetImportError) {
      return error.failure
    }
    throw error
  }
}

export async function importPetImageFromPath(src: string): Promise<CustomPet> {
  const classified = classifyFile(src)
  if (!classified) {
    throw new PetImportError('unsupportedFile')
  }
  let srcStat: Awaited<ReturnType<typeof stat>>
  try {
    srcStat = await stat(src)
  } catch {
    throw new PetImportError('fileUnreadable')
  }
  if (!srcStat.isFile()) {
    throw new PetImportError('notAFile')
  }
  if (srcStat.size > MAX_BYTES) {
    throw new PetImportError('fileTooLarge', {
      size: (srcStat.size / (1024 * 1024)).toFixed(1),
      max: MAX_BYTES / (1024 * 1024)
    })
  }

  const dir = getPetsDir()
  await mkdir(dir, { recursive: true })
  const id = randomUUID()
  // Keep the extension so pet:read can recover MIME type without another lookup.
  const fileName = `${id}${classified.ext}`
  const dest = join(dir, fileName)
  try {
    await copyFile(src, dest)
  } catch {
    await rm(dest, { force: true }).catch(() => {})
    throw new PetImportError('saveFailed')
  }

  const label = capPetLabel(basename(src, extname(src)), CUSTOM_PET_DEFAULT_LABEL)
  return {
    id,
    label,
    fileName,
    mimeType: classified.mimeType,
    kind: 'image'
  }
}

export async function importPetBundleFromPath(picked: string): Promise<CustomPet> {
  let bundleDir: string
  try {
    const pickedStat = await stat(picked)
    bundleDir = pickedStat.isDirectory() ? picked : dirname(picked)
  } catch {
    throw new PetImportError('pathUnreadable')
  }

  const manifestPath = join(bundleDir, 'pet.json')
  let manifestStat: Awaited<ReturnType<typeof stat>>
  try {
    manifestStat = await stat(manifestPath)
  } catch {
    throw new PetImportError('manifestMissing')
  }
  if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
    throw new PetImportError('manifestInvalid')
  }
  if (await isSymlink(manifestPath)) {
    throw new PetImportError('manifestSymlink')
  }

  let manifest: ResolvedPetManifest<PetManifest>
  try {
    const raw = await readFile(manifestPath, 'utf8')
    // Recheck the read size because the file may have grown after stat.
    if (Buffer.byteLength(raw, 'utf8') > MAX_MANIFEST_BYTES) {
      throw new Error('pet.json exceeded the manifest size limit.')
    }
    manifest = applyCodexPetDefaults(PetManifestSchema.parse(parseJsonWithoutByteOrderMark(raw)))
  } catch (error) {
    throw new PetImportError(
      'manifestParseFailed',
      {},
      error instanceof Error ? error.message : 'parse error'
    )
  }

  const { sheetSrc, sheetClass } = await resolveBundleSpritesheetSource(manifest, bundleDir)
  const sprite = await buildBundleSprite(manifest, sheetSrc)

  // Ignore manifest IDs to prevent collisions, unsafe paths and re-import overwrites.
  const id = randomUUID()
  const root = getPetsDir()
  await mkdir(root, { recursive: true })
  const destDir = join(root, id)
  const sheetExt = sheetClass.ext
  const sheetFileName = `spritesheet${sheetExt}`
  // Stage beside the destination so failed copies cannot publish a partial bundle.
  const tmpDir = `${destDir}.tmp`
  try {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    await mkdir(tmpDir, { recursive: true })
    await copyFileNoFollow(sheetSrc, join(tmpDir, sheetFileName))
    await copyFileNoFollow(manifestPath, join(tmpDir, 'pet.json'))
    await rename(tmpDir, destDir)
  } catch {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    throw new PetImportError('bundleSaveFailed')
  }

  const label = capPetLabel(
    manifest.displayName ?? manifest.id ?? basename(bundleDir),
    PET_BUNDLE_DEFAULT_LABEL
  )
  return {
    id,
    label,
    fileName: sheetFileName,
    mimeType: sheetClass.mimeType,
    kind: 'bundle',
    sprite,
    ...(manifest.fps !== undefined ? { spriteFps: manifest.fps } : {})
  }
}

export async function deletePetFile(
  id: string,
  fileName: string,
  kind?: 'image' | 'bundle'
): Promise<void> {
  if (!isSafeId(id)) {
    return
  }
  if ((kind ?? 'image') === 'bundle') {
    // Recheck containment before recursive removal.
    const root = normalize(getPetsDir())
    const target = normalize(join(root, id))
    if (!target.startsWith(root + sep)) {
      return
    }
    try {
      await rm(target, { recursive: true, force: true })
    } catch (error) {
      console.warn('[pet-overlay] pet:delete (bundle) failed', error)
    }
    return
  }
  const filePath = resolvePetFile(id, fileName, 'image')
  if (!filePath) {
    return
  }
  try {
    await rm(filePath, { force: true })
  } catch (error) {
    console.warn('[pet-overlay] pet:delete failed', error)
  }
}
