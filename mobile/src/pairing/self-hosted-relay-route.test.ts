import { expect, it, vi } from 'vitest'
import { resolvePairingInviteThroughDirector } from './mobile-relay-invite-director'
import { requirePrivateRelayRoute } from '../transport/self-hosted-endpoint'

vi.mock('../distribution', () => ({ selfHosted: true }))

const directorUrl = 'https://private.example:8443'
const relay = {
  v: 1 as const,
  directorUrl,
  cellUrl: directorUrl,
  assignmentEpoch: 1,
  relayHostId: 'AbCdEf0123_-xyZ9',
  inviteToken: 'abcdefghijklmnopqrstuvwxyzABCDEFGH012345678',
  inviteExpiresAt: Date.now() + 300_000,
  e2eeFraming: 2 as const
}

it('rejects cached routes and responses that replace the pinned director origin', () => {
  const other = 'https://other.example'
  expect(() => requirePrivateRelayRoute(relay)).not.toThrow()
  expect(() => requirePrivateRelayRoute({ ...relay, cellUrl: other })).toThrow(/director origin/)
  expect(() =>
    requirePrivateRelayRoute({ directorUrl: other, cellUrl: other }, directorUrl)
  ).toThrow(/director origin/)
})

it.each(['https://other.example', 'https://private.example'])(
  'rejects a newer director move to %s',
  async (cellUrl) => {
    const socket = { close() {} } as WebSocket
    const result = resolvePairingInviteThroughDirector({ relay, createSocket: () => socket })
    socket.onmessage?.({
      data: JSON.stringify({ type: 'relay-moved', v: 1, cellUrl, assignmentEpoch: 2 })
    } as MessageEvent)
    await expect(result).rejects.toThrow(/invalid relay director move/)
  }
)
