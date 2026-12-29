import type { runtimeRelayAccount } from '../../runtime/mobile-cloud-relay/authentication/runtime-relay-policy'
import { cloudSessionServerKey } from '../../orca-profiles/cloud-session/profile-cloud-session-server'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES } from '../../../shared/agent-session/capabilities/structured-agent-session-renderer-client-capabilities'
import { isFileMissing } from '#shared/errors/errno-code'
import { getSecretStore } from '../../../shared/secure-storage/secret-store'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  relayRuntimeChannelOpener,
  runtimeRelayLinkEntry,
  type RuntimeRelayCredentialStore
} from '../../../shared/remote-runtime/control/remote-runtime-relay-authenticated-channel'
import { RelayRuntimeDialMemory } from '../../../shared/remote-runtime/control/remote-runtime-relay-dial-memory'
import { parseRuntimeRelayEndpoint } from '../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { MobileRelayEndpoint } from '../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { SharedHostLinkEntry } from '../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import { desktopRelayPlatform, resolveDesktopRelay } from './desktop-platform'
import { forwardIntent, type ForwardIntent } from './forward-registry'

export function directoryKey(
  account: NonNullable<ReturnType<typeof runtimeRelayAccount>>,
  device: string
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        cloudSessionServerKey(account.config),
        account.config.relayDirectorUrl,
        account.owner,
        account.profileId,
        device
      ])
    )
    .digest('hex')
}

export type RecordEntry = {
  suspended?: boolean
  forwards?: ForwardIntent[]
  id: string
  name: string
  connection: PairedRuntimeConnection
  entry: SharedHostLinkEntry
}

type Snapshot = { key: string; hosts: RecordEntry[]; retiring: RecordEntry[] }

export function readCredentials(path: string, key: string): Snapshot {
  let encoded: string
  try {
    encoded = readFileSync(path, 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return { key, hosts: [], retiring: [] }
    }
    throw new Error('Cannot open the sealed Relay host directory')
  }
  try {
    const cipher = JSON.parse(encoded)
    const data = JSON.parse(getSecretStore().decryptString(Buffer.from(cipher, 'base64')))
    if (
      data.key !== key ||
      ![1, 2].includes(data.version) ||
      !Array.isArray(data.hosts) ||
      (data.version === 2 && !Array.isArray(data.retiring))
    ) {
      throw new Error('Invalid sealed directory')
    }
    const retiring = data.version === 2 ? data.retiring : []
    const snapshot = { key, hosts: data.hosts, retiring }
    validateBindings(snapshot)
    return snapshot
  } catch {
    throw new Error('Cannot open the sealed Relay host directory')
  }
}

function validateBindings({ hosts, retiring }: Snapshot): void {
  for (const host of [...hosts, ...retiring]) {
    if (
      host.forwards !== undefined &&
      forwardIntent
        .array()
        .parse(host.forwards)
        .some((intent) => intent.environmentId !== host.id)
    ) {
      throw new Error('Invalid Relay forward owner')
    }
    const reach = parseRuntimeRelayEndpoint(host.connection.endpoint)
    if (
      (host.suspended !== undefined && typeof host.suspended !== 'boolean') ||
      !host.id.startsWith('mygorca-') ||
      !host.entry ||
      !runtimeRelayLinkEntry(host.connection) ||
      !reach?.directorUrl ||
      reach.cellUrl !== reach.directorUrl ||
      [host.entry.offer, host.entry.resume].some(
        (item) =>
          item &&
          (item.relay.relayHostId !== reach.relayHostId || item.relay.cellUrl !== reach.directorUrl)
      )
    ) {
      throw new Error('Invalid Relay binding')
    }
  }
}

export function saveCredentials(
  path: string,
  snapshot: Snapshot,
  onPublicationError?: () => void
): void {
  validateBindings(snapshot)
  if (!snapshot.hosts.length && !snapshot.retiring.length) {
    rmSync(path, { force: true })
    return
  }
  const blob = getSecretStore().encryptString(JSON.stringify({ version: 2, ...snapshot }))
  let published = false
  try {
    if (
      !writeDurableSecureJsonFile(path, blob.toString('base64'), {
        onPublished: () => {
          published = true
        }
      })
    ) {
      throw new Error('Relay storage permissions unavailable')
    }
  } catch (error) {
    // After rename the old in-memory directory may no longer match the sealed file.
    if (published) {
      onPublicationError?.()
    }
    throw error
  }
}

export function connectDesktopRelay(
  host: RecordEntry,
  store: RuntimeRelayCredentialStore,
  lifecycle?: { onSocketClosed: () => void; onReady: () => void }
) {
  const reach = parseRuntimeRelayEndpoint(host.connection.endpoint)
  const pinnedStore = {
    ...store,
    validateRelay: (relay: MobileRelayEndpoint) => {
      if (
        !reach?.directorUrl ||
        relay.directorUrl !== reach.directorUrl ||
        relay.cellUrl !== reach.directorUrl ||
        relay.relayHostId !== reach.relayHostId
      ) {
        throw new Error('Invalid Relay binding')
      }
    }
  }
  const memory = new RelayRuntimeDialMemory()
  return new RemoteRuntimeSharedControlConnection(host.connection, {
    ...lifecycle,
    environmentId: host.id,
    clientCapabilities: STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES,
    binaryChannels: true,
    appHeartbeat: {},
    openChannel: (clientCapabilities) =>
      relayRuntimeChannelOpener(host.connection, {
        platform: desktopRelayPlatform,
        resolveRelay: resolveDesktopRelay,
        clientCapabilities,
        memory,
        newId: randomUUID,
        randomBytes: (n) => new Uint8Array(randomBytes(n)),
        store: pinnedStore
      })
  })
}

// A detached credential can only retire its own device on the original host.
const flushing = new Set<string>()
async function flushRetirement(path: string, key: string, host: RecordEntry): Promise<void> {
  if (flushing.has(host.id)) {
    return
  }
  flushing.add(host.id)
  const link = connectDesktopRelay(host, {
    entry: () => host.entry,
    save: (entry) => {
      const saved = readCredentials(path, key)
      const item = saved.retiring.find((item) => item.id === host.id)
      if (!item) {
        throw new Error('Relay retirement no longer pending')
      }
      item.entry = entry
      saveCredentials(path, saved)
      host.entry = entry
    }
  })
  try {
    const reply = await link.request<{ retired: boolean }>(
      'pairing.provisionRelay',
      { retireSelf: true },
      15000
    )
    if (reply.ok && reply.result.retired === true) {
      const saved = readCredentials(path, key)
      saved.retiring = saved.retiring.filter((item) => item.id !== host.id)
      saveCredentials(path, saved)
    }
  } catch {
    // A disconnect is not an acknowledgement. Keep the sealed record for retry.
  } finally {
    link.close()
    flushing.delete(host.id)
  }
}

export function retireCredentials(path: string, key: string, expected?: RecordEntry): boolean {
  const saved = readCredentials(path, key)
  const id = expected?.id
  const retiring = saved.hosts.filter((item) => id === undefined || item.id === id)
  if (
    expected &&
    (retiring.length !== 1 ||
      retiring[0]?.connection.hostPublicKeyB64 !== expected.connection.hostPublicKeyB64 ||
      retiring[0]?.connection.pairedDeviceId !== expected.connection.pairedDeviceId)
  ) {
    throw new Error('Relay authorization changed')
  }
  if (retiring.length) {
    saved.hosts = saved.hosts.filter((item) => id !== undefined && item.id !== id)
    for (const host of retiring) {
      delete host.forwards
    }
    saved.retiring.push(...retiring)
    saveCredentials(path, saved)
  }
  for (const host of saved.retiring) {
    void flushRetirement(path, key, host)
  }
  return saved.retiring.length > 0
}

export function sweepCredentials(folder: string, retire: boolean, keepKey?: string): boolean {
  let pending = false
  const errors: unknown[] = []
  for (const file of readdirSync(folder)) {
    const key = /^relay-([a-f0-9]{64})\.json$/.exec(file)?.[1]
    if (!key) {
      continue
    }
    const path = join(folder, file)
    try {
      if (retire && key !== keepKey) {
        if (retireCredentials(path, key)) {
          pending = true
        }
      } else {
        for (const host of readCredentials(path, key).retiring) {
          pending = true
          void flushRetirement(path, key, host)
        }
      }
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) {
    throw new AggregateError(errors, 'Cannot reconcile all sealed Relay host directories')
  }
  return pending
}
