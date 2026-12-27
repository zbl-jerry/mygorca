import { PetImportError } from '../../../shared/pets/pet-import-failure-copy'
import { readFile } from 'node:fs/promises'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { MAX_BYTES } from './pet-import-size-limits'
import {
  readWebpDimensionsFromBuffer,
  type PetManifestLike,
  type ResolvedPetManifest
} from './pet-bundle'

function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (
    buffer.byteLength < 24 ||
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47
  ) {
    return null
  }
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : null
}

function readGifDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 10 || buffer[0] !== 0x47 || buffer[1] !== 0x49 || buffer[2] !== 0x46) {
    return null
  }
  const width = buffer.readUInt16LE(6)
  const height = buffer.readUInt16LE(8)
  return width > 0 && height > 0 ? { width, height } : null
}

function readJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return null
  }
  let offset = 2
  while (offset + 4 <= buffer.byteLength) {
    if (buffer[offset] !== 0xff) {
      return null
    }
    while (offset < buffer.byteLength && buffer[offset] === 0xff) {
      offset += 1
    }
    if (offset >= buffer.byteLength) {
      return null
    }
    const marker = buffer[offset++]
    if (marker === 0xd9 || marker === 0xda) {
      return null
    }
    if (offset + 2 > buffer.byteLength) {
      return null
    }
    const length = buffer.readUInt16BE(offset)
    if (length < 2 || offset + length > buffer.byteLength) {
      return null
    }
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 carry frame dimensions.
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (length < 7) {
        return null
      }
      const height = buffer.readUInt16BE(offset + 3)
      const width = buffer.readUInt16BE(offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += length
  }
  return null
}

function readSheetDimensions(buffer: Buffer): { width: number; height: number } | null {
  // Parse image headers directly so both Electron and headless orcad validate spritesheets identically.
  return (
    readWebpDimensionsFromBuffer(buffer) ??
    readPngDimensions(buffer) ??
    readGifDimensions(buffer) ??
    readJpegDimensions(buffer)
  )
}

/** Without a frame layout, the renderer uses spriteFps. */
export async function buildBundleSprite<T extends PetManifestLike>(
  manifest: ResolvedPetManifest<T>,
  sheetSrc: string
): Promise<NonNullable<CustomPet['sprite']> | undefined> {
  let sprite: NonNullable<CustomPet['sprite']> | undefined
  if (manifest.frame) {
    // Decode only for layout validation; nativeImage may reject otherwise renderable WebP.
    const sheetBuf = await readFile(sheetSrc)
    // Recheck the read size because the file may have grown after stat.
    if (sheetBuf.byteLength > MAX_BYTES) {
      throw new PetImportError('sheetSizeLimitExceeded')
    }
    const dims = await readSheetDimensions(sheetBuf)
    if (!dims) {
      throw new PetImportError('sheetUndecodable')
    }
    const { width: fw, height: fh } = manifest.frame
    if (dims.width % fw !== 0 || dims.height % fh !== 0) {
      throw new PetImportError('sheetFrameMismatch', {
        sheetWidth: dims.width,
        sheetHeight: dims.height,
        frameWidth: fw,
        frameHeight: fh
      })
    }
    const columns = dims.width / fw
    const rows = dims.height / fh
    if (manifest.animations) {
      for (const [name, anim] of Object.entries(manifest.animations)) {
        if (anim.row >= rows) {
          throw new PetImportError('animationRowOutOfRange', { name, row: anim.row, rows })
        }
        if (anim.frames > columns) {
          throw new PetImportError('animationTooManyFrames', {
            name,
            frames: anim.frames,
            columns
          })
        }
        if (anim.frameDurationsMs && anim.frameDurationsMs.length !== anim.frames) {
          throw new PetImportError('animationDurationMismatch', {
            name,
            durations: anim.frameDurationsMs.length,
            frames: anim.frames
          })
        }
      }
      if (manifest.defaultAnimation && !manifest.animations[manifest.defaultAnimation]) {
        throw new PetImportError('defaultAnimationMissing', { name: manifest.defaultAnimation })
      }
    }
    sprite = {
      frameWidth: fw,
      frameHeight: fh,
      columns,
      rows,
      sheetWidth: dims.width,
      sheetHeight: dims.height,
      fps: manifest.fps ?? 8,
      defaultAnimation: manifest.defaultAnimation,
      animations: manifest.animations
    }
  }
  return sprite
}
