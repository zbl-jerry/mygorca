import { expect, it, vi } from 'vitest'
import { createMobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import { recoverMobileRelayPairing } from './mobile-relay-pairing-recovery'
import { promotePairingJournalCredential } from '../host-credentials/mobile-relay-credential-bundle'
import { matchesRelayIdentity } from '../transport/self-hosted-endpoint'

vi.mock('../distribution', () => ({ selfHosted: true }))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('../host-catalog/host-store', () => ({
  loadHosts: async () => [],
  savePairedHost: async () => {}
}))
vi.mock('../host-credentials/pairing-keychain', () => ({}))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('./mobile-relay-physical-client', () => ({
  connectMobileRelayForPairing: () => {
    throw new Error('unexpected transport')
  }
}))

function rePair(directorUrl: string, seed: number) {
  const journal = createMobileRelayPairingJournal({
    offer: {
      v: 2,
      endpoint: 'wss://desktop.test',
      publicKeyB64: 'same-key',
      deviceToken: 'device',
      relay: {
        v: 1,
        directorUrl,
        cellUrl: directorUrl,
        relayHostId: 'AbCdEf0123_-xyZ9',
        assignmentEpoch: 1,
        inviteToken: 'a'.repeat(43),
        inviteExpiresAt: 100,
        e2eeFraming: 2
      }
    },
    hostId: 'same-host',
    hostName: 'host',
    randomBytes: (length) => new Uint8Array(length).fill(seed)
  })
  journal.metadata.authorizationMode = 'relay-basis'
  const bundle = promotePairingJournalCredential({
    journal,
    installed: {
      v: 1,
      reqId: journal.metadata.installReqId,
      authorizationMode: 'relay-basis',
      currentVersion: 1,
      resumeExpiresAt: 1000
    }
  })
  return { journal, bundle }
}

it('keeps the two services separate on either side of a crash during same-key re-pairing', async () => {
  const old = rePair('https://first.test', 1)
  const next = rePair('https://second.test', 2)
  const oldRoute = old.journal.metadata.relay
  expect(matchesRelayIdentity(oldRoute, next.bundle.relayIdentity)).toBe(false)
  expect(matchesRelayIdentity(oldRoute, undefined)).toBe(false)
  expect(matchesRelayIdentity(oldRoute, old.bundle.relayIdentity)).toBe(true)
  for (const saved of [old.bundle, next.bundle]) {
    const attempted: string[] = []
    const result = await recoverMobileRelayPairing({
      loadJournal: async () => next.journal,
      loadHosts: async () => [
        { ...old.journal.metadata.host, deviceToken: 'device', relay: oldRoute }
      ],
      readCredentialBundle: async () => saved,
      now: () => 101,
      connectRelay({ credential, relay }) {
        attempted.push(`${relay.directorUrl} ${credential}`)
        throw new Error('offline')
      }
    })
    expect(result).toBe('deferred')
    expect(attempted).toEqual([`https://second.test ${next.journal.secrets.pendingResumeToken}`])
  }
})

it('retains a committed same-service re-pair until the new host credential is durable', async () => {
  const { journal, bundle } = rePair('https://same.test', 2)
  const oldHost = {
    ...journal.metadata.host,
    deviceToken: 'previous-device',
    relay: journal.metadata.relay
  }
  let stored: typeof journal | null = journal
  const result = await recoverMobileRelayPairing({
    loadJournal: async () => stored,
    loadHosts: async () => [oldHost],
    readCredentialBundle: async () => bundle,
    clearJournal: async () => {
      stored = null
    },
    now: () => 1_000_000,
    connectRelay() {
      throw new Error('offline')
    }
  })
  expect(result).toBe('deferred')
  expect(stored).toEqual(journal)
})

it.each(['missing', 'unreadable'])(
  'retains authorized installs offline with a %s bundle',
  async (state) => {
    const { journal } = rePair('https://same.test', 3)
    let saved: typeof journal | null = journal
    const result = await recoverMobileRelayPairing({
      loadJournal: async () => saved,
      readCredentialBundle: async () => {
        if (state === 'unreadable') {
          throw new Error('storage unavailable')
        }
        return null
      },
      clearJournal: async () => {
        saved = null
      },
      now: () => 1_000_000,
      connectRelay() {
        throw new Error('offline')
      }
    })
    expect(result).toBe('deferred')
    expect(saved).toEqual(journal)
  }
)
