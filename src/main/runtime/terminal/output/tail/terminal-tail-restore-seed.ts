import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { normalizeTerminalChunk, parseAnsiControlSequence } from '../terminal-ansi-normalization'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING,
  type TerminalLineRing
} from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { MAX_TAIL_LINES } from './terminal-tail-limits'
import { appendCompletedTerminalTranscript } from './terminal-tail-state'
import type { RetainedTailRedrawCursor } from './terminal-tail-redraw-buffer'

// Multi-MB restore payloads retain only a tail; cap spawn-path parsing to the relevant suffix.
export const MAX_RESTORE_TAIL_SEED_CHARS = 256 * 1024

export type RestoredTerminalTailSeed = {
  lines: TerminalLineRing
  transcriptLines: TerminalLineRing
  transcriptChars: number
  partialLine: string
  pendingAnsi: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  linesTotal: number
  preview: string | null
}

export type RestorableTerminalTailRecord = {
  lastOutputAt: number | null
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailTranscriptChars: number
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
  tailPreview: string | null
}

export function restoredTerminalTailSeedAllowed(record: RestorableTerminalTailRecord): boolean {
  return (
    record.lastOutputAt === null &&
    (record.tailPreview === null || record.tailPreview.length === 0) &&
    record.tailBuffer.length === 0 &&
    record.tailPartialLine.length === 0
  )
}

// Deliberately untouched: historical bytes must not read as fresh activity or a live wait signal.
export function applyRestoredTerminalTailSeed(
  record: RestorableTerminalTailRecord,
  seed: RestoredTerminalTailSeed,
  options: { cloneRings?: boolean; claimOwner?: boolean } = {}
): void {
  let lines = options.cloneRings ? seed.lines.clone() : seed.lines
  let transcriptLines = options.cloneRings ? seed.transcriptLines.clone() : seed.transcriptLines
  if (options.claimOwner) {
    lines = lines.ensureWritableForOwner(record)
    transcriptLines = transcriptLines.ensureWritableForOwner(record)
  }
  record.tailBuffer = lines
  record.tailTranscriptBuffer = transcriptLines
  record.tailTranscriptChars = seed.transcriptChars
  record.tailPartialLine = seed.partialLine
  record.tailPendingAnsi = seed.pendingAnsi
  record.tailRedrawCursor = seed.redrawCursor
  record.tailTruncated = seed.truncated
  // A terminal continuing a dormant pane's line cursors already counted these lines.
  record.tailLinesTotal = Math.max(record.tailLinesTotal, seed.linesTotal)
  record.tailPreview = seed.preview
}

/** Apply `seed` to eligible PTY/leaf targets, cloning rings if multiple independent leaves take it without the PTY. */
export function applyRestoredTerminalTailSeedToTargets(
  pty: RestorableTerminalTailRecord | null,
  leaves: readonly RestorableTerminalTailRecord[],
  seed: RestoredTerminalTailSeed
): boolean {
  let seedAttachedToPty = false
  if (pty && restoredTerminalTailSeedAllowed(pty)) {
    applyRestoredTerminalTailSeed(pty, seed, { claimOwner: true })
    seedAttachedToPty = true
  }
  let assignedToLeafWithoutPty = false
  for (const leaf of leaves) {
    if (restoredTerminalTailSeedAllowed(leaf)) {
      applyRestoredTerminalTailSeed(leaf, seed, {
        cloneRings: !seedAttachedToPty && assignedToLeafWithoutPty,
        claimOwner: !seedAttachedToPty
      })
      assignedToLeafWithoutPty = true
    }
  }
  return seedAttachedToPty
}

// SerializeAddon skips trailing blank rows and moves down and left before restoring column one.
function restoreTrailingBlankRows(text: string): string {
  // oxlint-disable-next-line no-control-regex -- final CUP, column one.
  const cursor = /\x1b\[\d+;1H$/.exec(text)
  if (!cursor) {
    return text
  }
  let move: RegExpExecArray | undefined
  // oxlint-disable-next-line no-control-regex -- the serializer's final CUD/CUB pair.
  for (const match of text.matchAll(/\x1b\[([1-9]\d{0,3})B\x1b\[[1-9]\d*D/g)) {
    move = match
  }
  if (!move || Number(move[1]) > MAX_TAIL_LINES) {
    return text
  }
  // Only pen, mode and saved-cursor controls may intervene before the absolute cursor restore.
  let index = move.index + move[0].length
  while (index < cursor.index) {
    const control = text[index] === '\x1b' ? parseAnsiControlSequence(text, index) : null
    if (!control || control.endIndex >= cursor.index) {
      return text
    }
    const allowed =
      control.kind === 'csi'
        ? 'mhlrH'.includes(control.final)
        : text.startsWith('\x1b7', index) || text.startsWith('\x1b]8;', index)
    if (!allowed) {
      return text
    }
    index = control.endIndex + 1
  }
  return text.slice(0, move.index) + '\n'.repeat(Number(move[1]))
}

export function buildRestoredTerminalTailSeed(text: string): RestoredTerminalTailSeed | null {
  let bounded = text
  let sliced = false
  if (bounded.length > MAX_RESTORE_TAIL_SEED_CHARS) {
    bounded = sliceTailAtCodeUnitLimit(bounded, MAX_RESTORE_TAIL_SEED_CHARS)
    // A sliced suffix may start mid-escape; restart after a whole line ending (CRs then LF) to avoid a phantom blank row.
    const anchor = /\r+\n?|\n/.exec(bounded)
    if (anchor) {
      bounded = bounded.slice(anchor.index + anchor[0].length)
    }
    sliced = true
  }
  const normalized = normalizeTerminalChunk(restoreTrailingBlankRows(bounded))
  const tail = appendNormalizedToTailBuffer(
    EMPTY_TAIL_LINE_RING,
    '',
    normalized.text,
    null,
    normalized.hasVerticalControl
  )
  if (tail.lines.length === 0 && tail.partialLine.length === 0) {
    return null
  }
  const transcript = appendCompletedTerminalTranscript(
    EMPTY_TRANSCRIPT_LINE_RING,
    0,
    tail.newlyCompletedLines,
    tail.newCompleteLines
  )
  return {
    lines: tail.lines,
    transcriptLines: transcript.lines,
    transcriptChars: transcript.characters,
    partialLine: tail.partialLine,
    pendingAnsi: normalized.pendingAnsi,
    redrawCursor: tail.redrawCursor,
    truncated: sliced || tail.truncated || transcript.truncated,
    linesTotal: tail.newCompleteLines,
    preview: null
  }
}
