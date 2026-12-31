import { expect, it, vi } from 'vitest'
import { routeWebRuntimeConnectionFrame } from './web-runtime-connection-frame-router'

it('delivers a terminal snapshot before the text event that follows it in the same socket read', async () => {
  const delivered: (string | number)[] = []
  const context: Parameters<typeof routeWebRuntimeConnectionFrame>[2] = {
    getState: () => 'connected',
    getSocket: () => null,
    getHandshake: () => ({
      framing: 'v2',
      channel: {
        openBinary: (data) => data,
        openText: (data) => data,
        sealBinary: vi.fn(),
        sealText: vi.fn()
      },
      helloText: vi.fn(),
      acceptReadyText: vi.fn(),
      transcriptHashB64: vi.fn(),
      sealAuth: vi.fn(),
      classifyAuthReply: vi.fn()
    }),
    pending: new Map(),
    subscriptions: new Map(),
    sendAuth: vi.fn(),
    setConnected: vi.fn(),
    authRejected: vi.fn()
  }
  context.subscriptions.set('pty', {
    id: 'pty',
    method: 'terminal.multiplex',
    params: {},
    needsReplay: false,
    awaitingFirstResponse: false,
    callbacks: {
      onBinary: (data) => delivered.push(data[0]),
      onResponse: () => delivered.push('driver')
    }
  })
  const frames = [
    new Uint8Array([3]).buffer,
    new Uint8Array([4]),
    JSON.stringify({ id: 'pty', ok: true, result: { type: 'driver-changed' } })
  ]
  await Promise.all(
    frames.map((frame) => routeWebRuntimeConnectionFrame(frame, undefined, context))
  )
  expect(delivered).toEqual([3, 4, 'driver'])
})
