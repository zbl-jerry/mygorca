import { requireRelayInstallStatus } from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { matchesRelayIdentity, requireBoundRelayRoute } from '../transport/self-hosted-endpoint'
import { Platform } from 'react-native'
import { selfHosted } from '../distribution'
import type { PairingGetEndpointsResult } from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import { MAX_INVITE_TTL_MS } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { loadHosts, savePairedHost } from '../host-catalog/host-store'
import {
  promotePairingJournalCredential,
  readMobileRelayCredentialBundle,
  writeMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { resolvePairingInviteThroughDirector } from './mobile-relay-invite-director'
import { movePairingJournal, type MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import {
  claimMobileRelayPairingJournalPublication,
  clearMobileRelayPairingJournal,
  finishRelayPairingPublication,
  loadMobileRelayPairingJournal,
  updateMobileRelayPairingJournal
} from './mobile-relay-pairing-journal-store'
import {
  connectMobileRelayForPairing,
  type PairingCandidateClient
} from './mobile-relay-physical-client'
import { isExplicitCredentialRejection } from '../transport/relay/relay-credential-eligibility'
import { createRecoveringPairingRelayCandidate } from './pairing-relay-candidate'
import { isConfirmed } from '../account/computers/computer-keys'
import { assertCommittedInstall, relayHost } from './pairing-relay-host'
import {
  relayCredentialProvision,
  relayPairingEndpointsRead
} from './mobile-relay-pairing-operations'

export type MobileRelayPairingRecoveryResult = 'none' | 'recovered' | 'deferred' | 'abandoned'

type RecoveryDependencies = {
  loadJournal: typeof loadMobileRelayPairingJournal
  updateJournal: typeof updateMobileRelayPairingJournal
  clearJournal: typeof clearMobileRelayPairingJournal
  claimJournal: typeof claimMobileRelayPairingJournalPublication
  readCredentialBundle: typeof readMobileRelayCredentialBundle
  writeCredentialBundle: typeof writeMobileRelayCredentialBundle
  loadHosts: typeof loadHosts
  savePairedHost: typeof savePairedHost
  connectRelay: typeof connectMobileRelayForPairing
  resolveInviteDirector: typeof resolvePairingInviteThroughDirector
  now: () => number
  platform: string
}

const defaultDependencies: RecoveryDependencies = {
  loadJournal: loadMobileRelayPairingJournal,
  updateJournal: updateMobileRelayPairingJournal,
  clearJournal: clearMobileRelayPairingJournal,
  claimJournal: claimMobileRelayPairingJournalPublication,
  readCredentialBundle: readMobileRelayCredentialBundle,
  writeCredentialBundle: writeMobileRelayCredentialBundle,
  loadHosts,
  savePairedHost,
  connectRelay: connectMobileRelayForPairing,
  resolveInviteDirector: resolvePairingInviteThroughDirector,
  now: Date.now,
  platform: Platform.OS
}

// Allow another invite lifetime after expiry so brief outages do not discard recoverable journals.
const ABANDON_GRACE_MS = 10 * 60 * 1000

type RecoveredPairing = { hostId: string; offerFingerprint: string }
type RecoveryOutcome = Exclude<MobileRelayPairingRecoveryResult, 'recovered'> | RecoveredPairing
let recoveryPromise: Promise<RecoveryOutcome> | null = null
let recoversOneOnly = false
/** Ends the wait of a pairing that a sign-in began, while it is unknown who is signed in. */
let stopWaiting: (() => void) | undefined

export function recoverMobileRelayPairing(
  overrides: Partial<RecoveryDependencies> = {},
  onlyJournalId?: string
): Promise<MobileRelayPairingRecoveryResult> {
  return sharedRecovery(overrides, onlyJournalId).then((result) =>
    typeof result === 'string' ? result : 'recovered'
  )
}

function sharedRecovery(
  overrides: Partial<RecoveryDependencies>,
  onlyJournalId?: string
): Promise<RecoveryOutcome> {
  if (recoveryPromise) {
    // That one may have passed over a newer pairing.
    return recoversOneOnly && onlyJournalId === undefined
      ? recoveryPromise.then((result) => (result === 'none' ? sharedRecovery(overrides) : result))
      : recoveryPromise
  }
  recoversOneOnly = onlyJournalId !== undefined
  const dependencies = { ...defaultDependencies, ...overrides }
  recoveryPromise = runRecovery(dependencies, onlyJournalId).finally(() => {
    recoveryPromise = null
  })
  return recoveryPromise
}

// Bound the wait without blocking a new scan; stale recovery loses journal ownership when superseded.
export async function settleMobileRelayPairingRecovery(
  timeoutMs: number,
  overrides: Partial<RecoveryDependencies> = {}
): Promise<RecoveredPairing | void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const result = await Promise.race([
    sharedRecovery(overrides).catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
  if (selfHosted && typeof result === 'object') {
    return result
  }
}

async function runRecovery(
  dependencies: RecoveryDependencies,
  onlyJournalId?: string
): Promise<RecoveryOutcome> {
  if (dependencies.platform === 'web') {
    return 'none'
  }
  let journal = await dependencies.loadJournal().catch(() => undefined)
  if (!journal) {
    return journal === null ? 'none' : 'deferred'
  }
  if (!matchesRelayIdentity(journal.metadata.relay, journal.secrets.relayIdentity)) {
    return 'deferred'
  }
  // No install was sent before path selection. Replaying this invite can consume a manual retry.
  if (selfHosted && !journal.metadata.winner && !journal.metadata.authorizationMode) {
    return 'deferred'
  }
  const { journalId, host } = journal.metadata
  // A pairing that began meanwhile has its own journal, which is not to be touched.
  if (onlyJournalId !== undefined && journalId !== onlyJournalId) {
    return 'none'
  }
  const { openedBy } = host
  if (openedBy !== undefined) {
    if (selfHosted) {
      return 'deferred'
    }
    const { phoneAccount } = await import('../account/phone-account')
    await phoneAccount.load()
    const signIn = phoneAccount.signInKey()
    if (signIn === undefined) {
      stopWaiting?.()
      stopWaiting = phoneAccount.subscribe(() => {
        if (phoneAccount.signInKey() !== undefined) {
          stopWaiting?.()
          void recoverMobileRelayPairing(dependencies, journalId).catch(() => {})
        }
      })
      return 'deferred'
    }
    if (signIn !== openedBy) {
      await dependencies.clearJournal(journalId).catch(() => {})
      return 'abandoned'
    }
  }
  const hostId = journal.metadata.host.id
  const recovered = { hostId, offerFingerprint: journal.metadata.offerFingerprint }
  const saved = await dependencies.readCredentialBundle(hostId).catch(() => undefined)
  const hosts = await dependencies.loadHosts().catch(() => undefined)
  if (selfHosted && (!hosts || saved === undefined)) {
    return 'deferred'
  }
  const bundle = matchesRelayIdentity(journal.metadata.relay, saved?.relayIdentity) ? saved : null
  const committedBundle = bundle?.current.token === journal.secrets.pendingResumeToken
  const existing = hosts?.find(({ id }) => id === hostId)
  if (
    existing?.relay?.relayHostId === journal.metadata.relay.relayHostId &&
    bundle &&
    (!selfHosted ||
      (committedBundle &&
        journal.metadata.hostPublished &&
        existing.publicKeyB64 === journal.metadata.host.publicKeyB64 &&
        matchesRelayIdentity(existing.relay, bundle.relayIdentity)))
  ) {
    await dependencies.clearJournal(journal.metadata.journalId)
    return recovered
  }
  // As for the opening itself: one the phone does not have yet needs a fresh answer.
  if (openedBy !== undefined) {
    if (!hosts) {
      return 'deferred'
    }
    if (!hosts.some((one) => one.publicKeyB64 === host.publicKeyB64)) {
      const { phoneAccount } = await import('../account/phone-account')
      const known = await phoneAccount.computerKeys().catch(() => null)
      if (!isConfirmed(known, host.publicKeyB64)) {
        if (!known) {
          return 'deferred'
        }
        await dependencies.clearJournal(journalId).catch(() => {})
        return 'abandoned'
      }
    }
  }

  const priorToken = selfHosted ? undefined : bundle?.current.token
  const credentials = recoveryCredentials(journal, priorToken, dependencies.now())
  // Track committed status separately so local publication failure cannot discard the only durable recovery record.
  let observedCommitted = selfHosted && committedBundle
  let rejectedCredentials = 0
  for (const credential of credentials) {
    let client: PairingCandidateClient | null = null
    try {
      client =
        credential.kind === 'invite'
          ? createInviteClient(journal, dependencies, (next) => {
              journal = next
            })
          : dependencies.connectRelay({
              relay: { ...journal.metadata.relay, inviteToken: journal.secrets.inviteToken },
              deviceToken: journal.secrets.deviceToken,
              desktopPublicKeyB64: journal.metadata.host.publicKeyB64,
              credential: credential.token,
              expectedCredentialKind: 'resume'
            })
      const endpoints = await getRecoveryStatus(client, journal, credential.kind)
      if (endpoints.installStatus?.state === 'committed') {
        observedCommitted = true
        await publishCommitted(journal, endpoints, dependencies)
        return recovered
      }
      if (credential.kind === 'invite' && endpoints.installStatus?.state === 'not-found') {
        journal = await transitionToInviteAuthorization(journal, dependencies)
        const installReply = await relayCredentialProvision.request(client, {
          reqId: journal.metadata.installReqId,
          newResumeTokenHash: journal.metadata.pendingResumeTokenHash
        })
        const installed = relayCredentialProvision.interpret(installReply)
        const reconciled = await getRecoveryStatus(client, journal, 'invite')
        assertCommittedInstall(reconciled.installStatus, installed)
        observedCommitted = true
        await publishCommitted(journal, reconciled, dependencies)
        return recovered
      }
    } catch (error) {
      // A transport failure alone cannot invalidate a pending installation.
      if (isExplicitCredentialRejection(error)) {
        rejectedCredentials++
      }
    } finally {
      client?.close()
    }
  }
  // Abandon uncommitted journals only after all credentials are rejected or invite expiry plus outage grace.
  // Cap expiry by phone-local creation time so lagging clocks cannot retain journals indefinitely.
  // A known committed install must retain its journal for local persistence retry.
  // A private install may have committed remotely just before the local bundle write.
  const effectiveInviteExpiry = Math.min(
    journal.metadata.relay.inviteExpiresAt,
    journal.metadata.host.lastConnected + MAX_INVITE_TTL_MS
  )
  if (
    !observedCommitted &&
    (rejectedCredentials === credentials.length ||
      (!selfHosted && effectiveInviteExpiry + ABANDON_GRACE_MS <= dependencies.now()))
  ) {
    await dependencies.clearJournal(journal.metadata.journalId).catch(() => {})
    return 'abandoned'
  }
  return 'deferred'
}

function recoveryCredentials(
  journal: MobileRelayPairingJournal,
  priorToken: string | undefined,
  now: number
): { kind: 'resume' | 'invite'; token: string }[] {
  const credentials: { kind: 'resume' | 'invite'; token: string }[] = [
    { kind: 'resume', token: journal.secrets.pendingResumeToken }
  ]
  if (priorToken && priorToken !== journal.secrets.pendingResumeToken) {
    credentials.push({ kind: 'resume', token: priorToken })
  }
  if (journal.metadata.relay.inviteExpiresAt > now) {
    credentials.push({ kind: 'invite', token: journal.secrets.inviteToken })
  }
  return credentials
}

function createInviteClient(
  journal: MobileRelayPairingJournal,
  dependencies: RecoveryDependencies,
  replaceJournal: (journal: MobileRelayPairingJournal) => void
): PairingCandidateClient {
  return createRecoveringPairingRelayCandidate({
    journal,
    connect: (relay) =>
      dependencies.connectRelay({
        relay,
        deviceToken: journal.secrets.deviceToken,
        desktopPublicKeyB64: journal.metadata.host.publicKeyB64
      }),
    resolveDirector: (relay) => dependencies.resolveInviteDirector({ relay }),
    persistMove: async (relay) => {
      const next = movePairingJournal(journal, relay)
      await dependencies.updateJournal(journal.metadata.journalId, () => next.metadata)
      replaceJournal(next)
    },
    now: dependencies.now
  })
}

async function getRecoveryStatus(
  client: PairingCandidateClient,
  journal: MobileRelayPairingJournal,
  kind: 'resume' | 'invite'
) {
  const reply = await relayPairingEndpointsRead.request(client, {
    installReqId: journal.metadata.installReqId,
    ...(kind === 'resume' ? { resumeConfirmReqId: journal.metadata.resumeConfirmReqId } : {})
  })
  const endpoints = relayPairingEndpointsRead.interpret(reply)
  if (selfHosted) {
    if (!endpoints.relay) {
      throw new Error('Missing private relay endpoint')
    }
    requireRelayInstallStatus(endpoints, journal.metadata.installReqId)
    requireBoundRelayRoute(endpoints.relay, journal.secrets.relayIdentity)
  }
  return endpoints
}

async function transitionToInviteAuthorization(
  journal: MobileRelayPairingJournal,
  dependencies: RecoveryDependencies
): Promise<MobileRelayPairingJournal> {
  const next: MobileRelayPairingJournal = {
    ...journal,
    metadata: {
      ...journal.metadata,
      winner: 'relay',
      authorizationMode: 'relay-basis'
    }
  }
  // Why: the branch change becomes durable only after authoritative not-found.
  await dependencies.updateJournal(journal.metadata.journalId, () => next.metadata)
  return next
}

async function publishCommitted(
  journal: MobileRelayPairingJournal,
  endpoints: PairingGetEndpointsResult,
  dependencies: RecoveryDependencies
): Promise<void> {
  if (endpoints.installStatus?.state !== 'committed' || !endpoints.relay) {
    throw new Error('relay pairing recovery was not committed')
  }
  const installed = endpoints.installStatus.result
  const release = await dependencies.claimJournal(journal.metadata.journalId)
  try {
    const reconciledJournal: MobileRelayPairingJournal = {
      ...journal,
      metadata: {
        ...journal.metadata,
        winner: installed.authorizationMode === 'authenticated-direct' ? 'direct' : 'relay',
        authorizationMode: installed.authorizationMode
      }
    }
    if (journal.metadata.authorizationMode !== installed.authorizationMode) {
      await dependencies.updateJournal(journal.metadata.journalId, () => reconciledJournal.metadata)
    }
    await dependencies.writeCredentialBundle(
      promotePairingJournalCredential({ journal: reconciledJournal, installed })
    )
    await dependencies.savePairedHost(relayHost(reconciledJournal, endpoints.relay))
    await finishRelayPairingPublication(journal.metadata.journalId, dependencies)
  } finally {
    release()
  }
}

export function resetMobileRelayPairingRecoveryForTests(): void {
  recoveryPromise = null
}
