import { assert, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { buildRestoredTerminalTailSeed } from './terminal-tail-restore-seed'

async function restore(output: string) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  try {
    await emulator.write(output)
    const seed = buildRestoredTerminalTailSeed(emulator.getSnapshot().snapshotAnsi)
    assert(seed)
    return seed
  } finally {
    emulator.dispose()
  }
}

it('keeps a completed reply when input resumes on the next blank snapshot row', async () => {
  const seed = await restore('start\r\nphone\r\nphone reply\r\n')
  const next = normalizeTerminalChunk('desk\r\ndesk reply\r\n', seed.pendingAnsi)
  const tail = appendNormalizedToTailBuffer(
    seed.lines,
    seed.partialLine,
    next.text,
    seed.redrawCursor
  )
  expect(tail.lines.toArray()).toEqual(['start', 'phone', 'phone reply', 'desk', 'desk reply'])
  expect(seed.transcriptLines.toArray()).toEqual(['start', 'phone', 'phone reply'])
  expect(seed.linesTotal).toBe(3)
})

it('preserves blank rows across a pen reset without completing a same-row redraw', async () => {
  const seed = await restore('\x1b[31mdone\x1b[0m\r\n\r\n')
  expect(seed.lines.toArray()).toEqual(['done', ''])
  const redraw = await restore('pending\r')
  expect(redraw.linesTotal).toBe(0)
  expect(redraw.partialLine).toBe('pending')
  expect(redraw.redrawCursor?.column).toBe(0)
})

it('keeps the reply complete when the next row starts with a styled hyperlink', async () => {
  const seed = await restore('reply\r\n\x1b[4:3m\x1b]8;;https://example.invalid\x1b\\')
  expect(seed.transcriptLines.toArray()).toEqual(['reply'])
  expect(seed.partialLine).toBe('')
})
