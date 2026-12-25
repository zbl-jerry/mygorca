import { expect, it, vi } from 'vitest'
import { startPreProfilePairing } from './pre-profile-pairing-coordinator'
import { settleMobileRelayPairingRecovery } from './mobile-relay-pairing-recovery'
import {
  promotePairingJournalCredential,
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { createMobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import {
  claimMobileRelayPairingJournalPublication,
  discardSupersededRelayPairing,
  forgetUnfinishedRelayPairing,
  loadMobileRelayPairingJournal,
  releaseMobileRelayPairingJournal,
  saveMobileRelayPairingJournal,
  updateMobileRelayPairingJournal
} from './mobile-relay-pairing-journal-store'

const storage = vi.hoisted(() => new Map<string, string>())
let failDelete = ''
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo-crypto', () => ({
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(7)
}))
vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('../distribution', () => ({ selfHosted: true }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  }
}))
vi.mock('../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async (key: string) => storage.get(key) ?? null,
  writePairingKeychainItem: async (key: string, value: string) => storage.set(key, value),
  deletePairingKeychainItem: async (key: string) => {
    if (key === failDelete) {
      throw new Error('keychain unavailable')
    }
    storage.delete(key)
  }
}))

const offer = {
  v: 2,
  endpoint: 'wss://desktop.test',
  publicKeyB64: 'public',
  deviceToken: 'device',
  relay: {
    v: 1,
    directorUrl: 'https://relay.test',
    cellUrl: 'https://relay.test',
    relayHostId: 'AbCdEf0123_-xyZ9',
    assignmentEpoch: 1,
    inviteToken: 'a'.repeat(43),
    inviteExpiresAt: 100,
    e2eeFraming: 2
  }
} as const

function makeJournal(seed = 0) {
  return createMobileRelayPairingJournal({
    offer,
    hostId: 'paired',
    hostName: 'host',
    randomBytes: (length) => new Uint8Array(length).fill(seed)
  })
}

it('removal waits for the active publisher and fences late recovery only for the removed host', async () => {
  const journal = makeJournal()
  const { journalId } = journal.metadata
  await saveMobileRelayPairingJournal(journal)
  releaseMobileRelayPairingJournal(journalId)
  await discardSupersededRelayPairing('other')
  expect(await loadMobileRelayPairingJournal()).toEqual(journal)
  const release = await claimMobileRelayPairingJournalPublication(journalId)
  const removing = discardSupersededRelayPairing('paired')
  await updateMobileRelayPairingJournal(journalId, (metadata) => ({
    ...metadata,
    hostPublished: true
  }))
  release()
  await removing
  expect(storage.size).toBe(0)
  await expect(claimMobileRelayPairingJournalPublication(journalId)).rejects.toThrow('stale')

  await saveMobileRelayPairingJournal(journal)
  const duringScan = discardSupersededRelayPairing('paired')
  await saveMobileRelayPairingJournal({
    ...journal,
    secrets: { ...journal.secrets, deviceToken: 'exchanged' }
  })
  releaseMobileRelayPairingJournal(journalId)
  await duringScan
  expect(storage.size).toBe(0)
})

it('keeps an authorized journal across an unrelated scan after restart', async () => {
  const original = makeJournal(1)
  original.metadata.winner = 'relay'
  original.metadata.authorizationMode = 'relay-basis'
  await saveMobileRelayPairingJournal(original)
  releaseMobileRelayPairingJournal(original.metadata.journalId)
  const unrelated = makeJournal(2)
  unrelated.metadata.host.id = 'other'
  unrelated.metadata.host.publicKeyB64 = 'unrelated'
  await expect(saveMobileRelayPairingJournal(unrelated)).rejects.toThrow(/unfinished/i)
  expect(await loadMobileRelayPairingJournal()).toEqual(original)
  await discardSupersededRelayPairing('paired')
})

it('fences a previous same-key installation before a direct re-pair with a new local ID', async () => {
  const journal = makeJournal(3)
  journal.metadata.winner = 'relay'
  const { journalId } = journal.metadata
  await saveMobileRelayPairingJournal(journal)
  releaseMobileRelayPairingJournal(journalId)
  await discardSupersededRelayPairing('other', 'unrelated')
  expect(await loadMobileRelayPairingJournal()).toEqual(journal)
  const release = await claimMobileRelayPairingJournalPublication(journalId)
  const replacing = discardSupersededRelayPairing('new-id', journal.metadata.host.publicKeyB64)
  await updateMobileRelayPairingJournal(journalId, (metadata) => ({
    ...metadata,
    hostPublished: true
  }))
  release()
  await replacing
  expect(await loadMobileRelayPairingJournal()).toBeNull()
  await expect(claimMobileRelayPairingJournalPublication(journalId)).rejects.toThrow('stale')
})

it('preserves a committed secret when the same consumed QR is scanned again', async () => {
  const pending = makeJournal(4)
  pending.metadata.authorizationMode = 'relay-basis'
  await saveMobileRelayPairingJournal(pending)
  releaseMobileRelayPairingJournal(pending.metadata.journalId)
  const attempt = startPreProfilePairing({
    offer,
    timeoutMs: 5_000,
    dependencies: {
      resolveHostIdentity: async () => ({ id: 'new', name: 'host' }),
      recoverPendingJournal: () =>
        settleMobileRelayPairingRecovery(1_000, {
          loadHosts: async () => [],
          readCredentialBundle: async () => null,
          connectRelay() {
            throw new Error('original computer offline')
          }
        })
    }
  })
  await expect(attempt.result).rejects.toMatchObject({
    journalId: pending.metadata.journalId
  })
  expect(await loadMobileRelayPairingJournal()).toEqual(pending)
  const { journalId } = pending.metadata
  const release = await claimMobileRelayPairingJournalPublication(journalId)
  const forgetting = forgetUnfinishedRelayPairing(journalId)
  await updateMobileRelayPairingJournal(journalId, (metadata) => metadata)
  release()
  await forgetting
  expect(await loadMobileRelayPairingJournal()).toBeNull()
  await expect(claimMobileRelayPairingJournalPublication(journalId)).rejects.toThrow('stale')
  const other = makeJournal(6)
  other.metadata.host.publicKeyB64 = 'other'
  await saveMobileRelayPairingJournal(other)
  releaseMobileRelayPairingJournal(other.metadata.journalId)
  await forgetUnfinishedRelayPairing(journalId)
  expect(await loadMobileRelayPairingJournal()).toEqual(other)
  await discardSupersededRelayPairing('paired')
})

it('returns the recovered host instead of consuming the same single-use invitation twice', async () => {
  const journal = makeJournal(8)
  journal.metadata.authorizationMode = 'relay-basis'
  journal.metadata.hostPublished = true
  const bundle = promotePairingJournalCredential({
    journal,
    installed: {
      v: 1,
      reqId: journal.metadata.installReqId,
      authorizationMode: 'relay-basis',
      currentVersion: 1,
      resumeExpiresAt: 1_000
    }
  })
  await saveMobileRelayPairingJournal(journal)
  releaseMobileRelayPairingJournal(journal.metadata.journalId)
  const attempt = startPreProfilePairing({
    offer,
    timeoutMs: 5_000,
    dependencies: {
      resolveHostIdentity: async () => ({ id: 'new', name: 'host' }),
      recoverPendingJournal: () =>
        settleMobileRelayPairingRecovery(1_000, {
          loadHosts: async () => [
            { ...journal.metadata.host, deviceToken: 'device', relay: journal.metadata.relay }
          ],
          readCredentialBundle: async () => bundle
        })
    }
  })
  await expect(attempt.result).resolves.toEqual({ hostId: 'paired' })
  expect(await loadMobileRelayPairingJournal()).toBeNull()
})

it('retries a failed forget and removes the unpublished bundle without removing paired hosts', async () => {
  const pending = makeJournal(9)
  pending.metadata.authorizationMode = 'relay-basis'
  const { journalId, host, installReqId } = pending.metadata
  const bundle = promotePairingJournalCredential({
    journal: pending,
    installed: {
      v: 1,
      reqId: installReqId,
      authorizationMode: 'relay-basis',
      currentVersion: 1,
      resumeExpiresAt: 1_000
    }
  })
  await saveMobileRelayPairingJournal(pending)
  releaseMobileRelayPairingJournal(journalId)
  await writeMobileRelayCredentialBundle(bundle)
  failDelete = 'orca.mobile-relay.pairing-journal.v1'
  try {
    await expect(forgetUnfinishedRelayPairing(journalId)).rejects.toThrow('keychain unavailable')
  } finally {
    failDelete = ''
  }
  expect(await loadMobileRelayPairingJournal()).toEqual(pending)
  await forgetUnfinishedRelayPairing(journalId)
  expect(await readMobileRelayCredentialBundle(host.id)).toBeNull()
  expect(await loadMobileRelayPairingJournal()).toBeNull()

  storage.set('orca:hosts', JSON.stringify([host]))
  await writeMobileRelayCredentialBundle(bundle)
  await saveMobileRelayPairingJournal(pending)
  releaseMobileRelayPairingJournal(journalId)
  await forgetUnfinishedRelayPairing(journalId)
  expect(await readMobileRelayCredentialBundle(host.id)).toEqual(bundle)
  expect(await loadMobileRelayPairingJournal()).toBeNull()
})
