import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import { selfHosted } from '../distribution'
import { discardUnpublishedCredentials } from './unpaired-host-credential-deletion'
import {
  MobileRelayPairingJournalMetadataSchema,
  MobileRelayPairingJournalSecretsSchema,
  type MobileRelayPairingJournal,
  type MobileRelayPairingJournalMetadata
} from './mobile-relay-pairing-journal'
import {
  deletePairingKeychainItem,
  readPairingKeychainItem,
  writePairingKeychainItem
} from '../host-credentials/pairing-keychain'

const JOURNAL_STORAGE_KEY = 'orca:mobile-relay:pairing-journal:v1'
const JOURNAL_SECRET_KEY = 'orca.mobile-relay.pairing-journal.v1'
let journalMutation: Promise<void> = Promise.resolve()
// Running attempts release their barrier before removal or a direct re-pair can finish.
const inFlightJournalIds = new Map<string, { done: Promise<void>; release: () => void }>()
// Journals recovery is publishing right now; a superseding save waits for them.
const publications = new Map<string, Promise<void>>()

export class UnfinishedRelayPairingError extends Error {
  constructor(readonly journalId: string) {
    super('Unfinished Relay pairing. Reconnect to the previous host or forget the pending attempt.')
  }
}

export async function saveMobileRelayPairingJournal(
  journal: MobileRelayPairingJournal
): Promise<void> {
  requireNativeSecretStore()
  const metadata = MobileRelayPairingJournalMetadataSchema.parse(journal.metadata)
  const secrets = MobileRelayPairingJournalSecretsSchema.parse(journal.secrets)
  if (metadata.journalId !== secrets.journalId) {
    throw new Error('mobile relay pairing journal identity mismatch')
  }
  for (;;) {
    const blocked = await replaceJournal(metadata, secrets)
    if (!blocked) {
      return
    }
    // Why: waiting outside the mutation chain lets the publication clear its journal.
    await blocked.publication
  }
}

function replaceJournal(
  metadata: MobileRelayPairingJournalMetadata,
  secrets: MobileRelayPairingJournal['secrets']
): Promise<{ publication: Promise<void> } | null> {
  const mutation = journalMutation.then(async () => {
    const existingRaw = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
    const existing = existingRaw ? parseMetadata(existingRaw) : null
    const publication = existing ? publications.get(existing.journalId) : undefined
    if (publication && existing?.journalId !== metadata.journalId) {
      return { publication }
    }
    if (
      existing &&
      existing.journalId !== metadata.journalId &&
      (existing.winner !== undefined || existing.authorizationMode !== undefined)
    ) {
      if (inFlightJournalIds.has(existing.journalId)) {
        throw new Error('mobile relay pairing in progress')
      }
      if (selfHosted) {
        throw new UnfinishedRelayPairingError(existing.journalId)
      }
    }
    // Write discoverable metadata before secrets so a crash cannot leave an untracked bearer.
    await AsyncStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(metadata))
    await writePairingKeychainItem(JOURNAL_SECRET_KEY, JSON.stringify(secrets))
    if (existing) {
      releaseMobileRelayPairingJournal(existing.journalId)
    }
    inFlightJournalIds.set(metadata.journalId, publicationBarrier())
    return null
  })
  journalMutation = mutation.then(
    () => undefined,
    () => undefined
  )
  return mutation
}

// Claim the current journal while publishing; superseding scans wait so late recovery cannot overwrite newer pairing credentials.
export async function claimMobileRelayPairingJournalPublication(
  journalId: string
): Promise<() => void> {
  const { done, release } = publicationBarrier()
  const claim = journalMutation.then(async () => {
    const raw = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
    if ((raw ? parseMetadata(raw) : null)?.journalId !== journalId) {
      throw new Error('stale mobile relay pairing journal')
    }
    publications.set(journalId, done)
  })
  journalMutation = claim.catch(() => {})
  await claim
  return () => {
    publications.delete(journalId)
    release()
  }
}

export async function loadMobileRelayPairingJournal(): Promise<MobileRelayPairingJournal | null> {
  requireNativeSecretStore()
  const load = journalMutation.then(async () => {
    const rawMetadata = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
    if (rawMetadata === null) {
      await deletePairingKeychainItem(JOURNAL_SECRET_KEY).catch(() => {})
      return null
    }
    const metadata = parseMetadata(rawMetadata)
    if (!metadata) {
      await removeIncompleteJournal()
      return null
    }
    const rawSecrets = await readPairingKeychainItem(JOURNAL_SECRET_KEY)
    if (rawSecrets === null) {
      await AsyncStorage.removeItem(JOURNAL_STORAGE_KEY)
      return null
    }
    const secrets = parseSecrets(rawSecrets)
    if (!secrets || secrets.journalId !== metadata.journalId) {
      await removeIncompleteJournal()
      return null
    }
    return { metadata, secrets }
  })
  // Serialize reads and cleanup with saves so recovery cannot delete a new scan’s journal.
  journalMutation = load.then(
    () => undefined,
    () => undefined
  )
  return load
}

async function removeIncompleteJournal(): Promise<void> {
  // Remove metadata before secrets so a second crash leaves only a self-cleaning orphan.
  await AsyncStorage.removeItem(JOURNAL_STORAGE_KEY)
  await deletePairingKeychainItem(JOURNAL_SECRET_KEY).catch(() => {})
}

export async function updateMobileRelayPairingJournal(
  journalId: string,
  update: (metadata: MobileRelayPairingJournalMetadata) => MobileRelayPairingJournalMetadata
): Promise<void> {
  const mutation = journalMutation.then(async () => {
    const raw = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
    const current = raw ? parseMetadata(raw) : null
    if (!current || current.journalId !== journalId) {
      throw new Error('stale mobile relay pairing journal')
    }
    const next = MobileRelayPairingJournalMetadataSchema.parse(update(current))
    if (next.journalId !== journalId) {
      throw new Error('mobile relay pairing journal identity mismatch')
    }
    await AsyncStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(next))
  })
  journalMutation = mutation.catch(() => {})
  return mutation
}

export async function finishRelayPairingPublication(
  journalId: string,
  store: {
    updateJournal: typeof updateMobileRelayPairingJournal
    clearJournal: typeof clearMobileRelayPairingJournal
  }
): Promise<void> {
  // The token may already have been scrubbed after key migration when a failed clear is retried.
  if (selfHosted) {
    await store.updateJournal(journalId, (metadata) => ({ ...metadata, hostPublished: true }))
  }
  await store.clearJournal(journalId)
}

export async function clearMobileRelayPairingJournal(journalId: string): Promise<void> {
  const mutation = journalMutation.then(async () => {
    const raw = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
    const current = raw ? parseMetadata(raw) : null
    if (current && current.journalId !== journalId) {
      throw new Error('stale mobile relay pairing journal')
    }
    await AsyncStorage.removeItem(JOURNAL_STORAGE_KEY)
    await deletePairingKeychainItem(JOURNAL_SECRET_KEY)
    releaseMobileRelayPairingJournal(journalId)
  })
  journalMutation = mutation.catch(() => {})
  return mutation
}

export const isMobileRelayPairingInFlight = (): boolean => inFlightJournalIds.size > 0

// Leave the released journal for recovery; later scans may replace it.
export function releaseMobileRelayPairingJournal(journalId: string): void {
  inFlightJournalIds.get(journalId)?.release()
  inFlightJournalIds.delete(journalId)
}

function publicationBarrier() {
  let release = (): void => {}
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  return { done, release }
}

export async function discardSupersededRelayPairing(
  hostId: string,
  publicKeyB64?: string,
  beforeDiscard?: () => void
): Promise<void> {
  return discardMatchingJournal(
    (current) => current.host.id === hostId || current.host.publicKeyB64 === publicKeyB64,
    beforeDiscard
  )
}

export function forgetUnfinishedRelayPairing(journalId: string): Promise<void> {
  return discardMatchingJournal((current) => current.journalId === journalId)
}

async function discardMatchingJournal(
  matches: (current: MobileRelayPairingJournalMetadata) => boolean,
  beforeDiscard?: () => void
): Promise<void> {
  if (!selfHosted || Platform.OS === 'web') {
    return
  }
  for (;;) {
    const mutation = journalMutation.then(async () => {
      const raw = await AsyncStorage.getItem(JOURNAL_STORAGE_KEY)
      const current = raw ? parseMetadata(raw) : null
      if (!current || !matches(current)) {
        return null
      }
      const { journalId } = current
      const publication = publications.get(journalId) ?? inFlightJournalIds.get(journalId)?.done
      if (publication) {
        return { publication }
      }
      beforeDiscard?.()
      if (!current.hostPublished && (current.authorizationMode || current.winner)) {
        await discardUnpublishedCredentials(current.host.id, current.pendingResumeTokenHash)
      }
      // Keep the journal discoverable when native deletion fails.
      await deletePairingKeychainItem(JOURNAL_SECRET_KEY)
      await AsyncStorage.removeItem(JOURNAL_STORAGE_KEY)
      return null
    })
    journalMutation = mutation.then(
      () => undefined,
      () => undefined
    )
    const blocked = await mutation
    if (!blocked) {
      return
    }
    // A publisher needs both queues to finish, so wait outside the journal and host mutations.
    await blocked.publication
  }
}

function parseMetadata(raw: string): MobileRelayPairingJournalMetadata | null {
  try {
    const result = MobileRelayPairingJournalMetadataSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

function parseSecrets(raw: string) {
  try {
    const result = MobileRelayPairingJournalSecretsSchema.safeParse(JSON.parse(raw))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

function requireNativeSecretStore(): void {
  if (Platform.OS === 'web') {
    throw new Error('Orca Relay pairing requires a native secret store')
  }
}
