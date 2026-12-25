import { expect, it, vi } from 'vitest'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import { FakeSession, bundle, relay } from '../connection/mobile-endpoint-supervisor-test-fakes'
import { confirmMobileRelayResume } from './mobile-relay-resume-confirmation'
import { rotateMobileRelayCredential } from './mobile-relay-credential-rotation'

vi.mock('../../distribution', () => ({ selfHosted: true }))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('../../host-credentials/pairing-keychain', () => ({}))

const directorUrl = 'https://private.example'
it.each([
  ['https://private.example:8443', relay.relayHostId, 'not-found'],
  [directorUrl, 'AbCdEf0123_-xyZ8', 'committed']
])(
  'retains the pending credential when rotation changes identity to %s %s on %s',
  async (origin, relayHostId, state) => {
    const client = new FakeSession('connected')
    const endpoint = { ...relay, directorUrl: origin, cellUrl: origin, relayHostId }
    const reqId = 'rotate-AAAAAAAAAAAAAAAAAAAAAA'
    const result = {
      v: 1,
      reqId,
      authorizationMode: 'authenticated-direct',
      currentVersion: 3,
      resumeExpiresAt: 2_000
    }
    client.sendRequest.mockResolvedValue({
      id: 'reply',
      ok: true,
      _meta: { runtimeId: 'host' },
      result: {
        v: 1,
        relay: endpoint,
        installStatus: { v: 1, reqId, state, ...(state === 'committed' ? { result } : {}) }
      }
    })
    let stored: MobileRelayCredentialBundle = {
      ...bundle,
      relayIdentity: { directorUrl, relayHostId: relay.relayHostId }
    }
    await expect(
      rotateMobileRelayCredential({
        client,
        bundle: stored,
        randomBytes: (length) => new Uint8Array(length),
        writeBundle: async (next) => {
          stored = next
        }
      })
    ).rejects.toThrow(/original Relay service/)
    expect(stored.current).toEqual(bundle.current)
    expect(stored.pending?.reqId).toBe(reqId)
  }
)

it('rejects confirmation from a different cell with the same relay host ID', async () => {
  const pinned = { ...relay, directorUrl, cellUrl: directorUrl }
  await expect(
    confirmMobileRelayResume({
      relay: pinned,
      resumeConfirmReqId: 'resume-1',
      isClosed: () => false,
      sendEarlyRpc: async () => ({
        id: 'reply',
        ok: true,
        _meta: { runtimeId: 'host' },
        result: {
          v: 1,
          relay: { ...pinned, cellUrl: 'https://other.example' },
          resumeConfirmation: {
            v: 1,
            reqId: 'resume-1',
            currentVersion: 2,
            acceptedAs: 'current',
            renewed: true,
            resumeExpiresAt: 2000
          }
        }
      })
    })
  ).rejects.toThrow(/original Relay service/)
})

it.each(['outer', 'nested'])(
  'rejects a committed receipt with an unrelated %s request ID',
  async (wrong) => {
    const client = new FakeSession('connected')
    const reqId = 'pending-1'
    const pending = { token: 'p'.repeat(43), hash: 'q'.repeat(43), reqId }
    const route = { ...relay, directorUrl, cellUrl: directorUrl }
    const result = {
      v: 1,
      reqId: wrong === 'nested' ? 'other' : reqId,
      authorizationMode: 'authenticated-direct',
      currentVersion: 3,
      resumeExpiresAt: 2_000
    }
    client.sendRequest.mockResolvedValue({
      id: 'reply',
      ok: true,
      _meta: { runtimeId: 'host' },
      result: {
        v: 1,
        relay: route,
        installStatus: {
          v: 1,
          reqId: wrong === 'outer' ? 'other' : reqId,
          state: 'committed',
          result
        }
      }
    })
    let stored: MobileRelayCredentialBundle = {
      ...bundle,
      pending,
      relayIdentity: { directorUrl, relayHostId: relay.relayHostId }
    }
    await expect(
      rotateMobileRelayCredential({
        client,
        bundle: stored,
        writeBundle: async (next) => {
          stored = next
        }
      })
    ).rejects.toThrow(/pending request/)
    expect(stored.pending).toEqual(pending)
  }
)
