import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import {
  setRelayOwner,
  requireHost,
  requireConnectedHost,
  suspendHost,
  verifyLink,
  type BoundHost,
  type Directory
} from './session'
import { closeRelayForwards, stopRelayWatches, type ForwardIntent } from './forward-registry'
import { randomUUID } from 'node:crypto'
import {
  directoryKey,
  readCredentials,
  saveCredentials,
  connectDesktopRelay,
  retireCredentials,
  sweepCredentials,
  type RecordEntry
} from './desktop-credentials'
import { join } from 'node:path'
import { boundMygoDeviceId, verifiedMygoDeviceId } from '../mygo-device'
import { orcadServedProfileId } from '../orcad-served-profile'
import {
  runtimeRelayAccount,
  RUNTIME_RELAY_CAPABILITY
} from '../../runtime/mobile-cloud-relay/authentication/runtime-relay-policy'
import { parseRuntimeRelayInvite } from '../../runtime/rpc/server/pairing/runtime-relay-invite'
import { getOrcaProfileDirectory } from '../../orca-profiles/profile-storage-paths'
import { cloudSessionServerKey } from '../../orca-profiles/cloud-session/profile-cloud-session-server'
import { sealedStorageRefusal } from '../../orca-profiles/cloud-session/profile-cloud-session-sealing'
import { runtimeRelayLinkEntry } from '../../../shared/remote-runtime/control/remote-runtime-relay-authenticated-channel'
import { runtimeRelayEndpoint } from '../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'

let active: Directory | undefined
let scheduleRetirementRetry: (() => void) | undefined

function reconcileCredentials(folder: string, retire: boolean, keepKey?: string) {
  try {
    if (sweepCredentials(folder, retire, keepKey)) {
      scheduleRetirementRetry?.()
    }
  } catch (error) {
    // A later unreadable file must not strand earlier revocations in the same sweep.
    scheduleRetirementRetry?.()
    throw error
  }
}

function closeHost(host: BoundHost) {
  stopRelayWatches(host.id)
  closeRelayForwards(host.id, true)
  host.link?.close()
}

export function closeRuntimeRelays(clear = false): void {
  const old = active
  active = undefined
  setRelayOwner()
  for (const host of old?.hosts.values() ?? []) {
    closeHost(host)
  }
  const profile = orcadServedProfileId()
  if (clear && profile && process.env.MYGORCA_CONTROL === '1') {
    reconcileCredentials(getOrcaProfileDirectory(profile), true)
  }
}

export function installDesktopRelayCleanup(profile: string, rpc: OrcaRuntimeRpcServer) {
  const hasDevice = (id: string) => {
    const registry = rpc.getDeviceRegistry()
    if (!registry?.isReadable()) {
      throw new Error('Cannot verify the paired device registry')
    }
    return !!registry.getDevice(id)
  }
  const folder = getOrcaProfileDirectory(profile)
  let timer: NodeJS.Timeout | undefined
  let delay = 60_000
  function scheduleRetry() {
    if (timer) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      try {
        if (!sweepCredentials(folder, false)) {
          delay = 60_000
          return
        }
      } catch {
        console.error('[mygorca] Cannot read pending Relay revocations')
      }
      delay = Math.min(delay * 2, 5 * 60_000)
      scheduleRetry()
    }, delay)
    timer.unref()
  }
  const reconcile = (signOut: boolean) => {
    const device = boundMygoDeviceId()
    const account = runtimeRelayAccount()
    if (signOut || (device && !hasDevice(device))) {
      closeRuntimeRelays(true)
    } else {
      const keep = account && device ? directoryKey(account, device) : undefined
      reconcileCredentials(folder, !!keep, keep)
    }
  }
  function dispose() {
    clearTimeout(timer)
    if (scheduleRetirementRetry === scheduleRetry) {
      scheduleRetirementRetry = undefined
    }
  }
  scheduleRetirementRetry = scheduleRetry
  try {
    reconcile(false)
  } catch (error) {
    dispose()
    throw error
  }
  return { reconcile, dispose }
}

function directory(device: string): Directory {
  const account = runtimeRelayAccount()
  if (
    !account ||
    !device ||
    verifiedMygoDeviceId() !== device ||
    account.profileId !== orcadServedProfileId() ||
    sealedStorageRefusal()
  ) {
    throw new Error(
      'A bound Mygorca desktop, sealed storage and self-hosted Relay access are required'
    )
  }
  const key = directoryKey(account, device)
  if (active?.key === key && active.director === account.config.relayDirectorUrl) {
    return active
  }
  closeRuntimeRelays()
  const path = join(getOrcaProfileDirectory(account.profileId, account.root), `relay-${key}.json`)
  const hosts = new Map<string, BoundHost>()
  for (const host of readCredentials(path, key).hosts) {
    hosts.set(host.id, host)
  }
  const dir = { path, key, device, director: account.config.relayDirectorUrl, hosts }
  active = dir
  setRelayOwner({
    valid: () => {
      const current = runtimeRelayAccount()
      return (
        active === dir &&
        verifiedMygoDeviceId() === device &&
        current?.owner === account.owner &&
        current.profileId === account.profileId &&
        current.profileId === orcadServedProfileId() &&
        !sealedStorageRefusal() &&
        cloudSessionServerKey(current.config) === cloudSessionServerKey(account.config) &&
        current.config.relayDirectorUrl === dir.director
      )
    },
    close: closeRuntimeRelays
  })
  hosts.forEach((host) => restore(dir, host))
  return dir
}

function restore(dir: Directory, host: BoundHost) {
  if (!host.suspended && host.forwards?.length) {
    void import('./port-forward')
      .then(({ restoreForwards }) => restoreForwards(dir.device, host))
      .catch(() => console.error('[mygorca] Cannot restore Relay forwards'))
  }
}

export function isCurrentRelay(device: string, id: string, connection: RecordEntry['connection']) {
  const dir = active
  return (
    dir?.device === device &&
    !dir.hosts.get(id)?.suspended &&
    dir.hosts.get(id)?.connection === connection &&
    directory(device) === dir
  )
}

export function loadRelayForwards(device: string) {
  if (runtimeRelayAccount()) {
    directory(device)
  }
}

export function savedForwards(device: string, environmentId: string) {
  return directory(device).hosts.get(environmentId)?.forwards ?? []
}

export function saveForwards(device: string, environmentId: string, forwards: ForwardIntent[]) {
  const dir = directory(device)
  const host = requireHost(dir, environmentId)
  const { id, name, connection, entry } = host
  persist(dir, { id, name, connection, entry, forwards, suspended: host.suspended })
  host.forwards = forwards
}

function persist(dir: Directory, next: RecordEntry): void {
  if (active !== dir || directory(dir.device) !== dir) {
    throw new Error('Relay authorization changed')
  }
  const saved = readCredentials(dir.path, dir.key)
  const index = saved.hosts.findIndex((host) => host.id === next.id)
  saved.hosts[index === -1 ? saved.hosts.length : index] = next
  saveCredentials(dir.path, saved, closeRuntimeRelays)
}

export async function listRuntimeRelays(device: string) {
  const hosts = directory(device).hosts
  return Array.from(hosts.values(), ({ id, name, suspended }) => ({ id, name, suspended }))
}

export function inspectStoredRelay(device: string, id: string) {
  const dir = directory(device)
  const { hostPublicKeyB64, pairedDeviceId } = requireHost(dir, id).connection
  return { ownerKey: dir.key, hostPublicKeyB64, pairedDeviceId }
}

export async function forgetRuntimeRelay(device: string, id: string): Promise<void> {
  const dir = directory(device)
  const host = requireHost(dir, id)
  dir.hosts.delete(id)
  closeHost(host)
  try {
    if (retireCredentials(dir.path, dir.key, host)) {
      scheduleRetirementRetry?.()
    }
  } catch (error) {
    scheduleRetirementRetry?.()
    closeRuntimeRelays()
    throw error
  }
}

export function inspectRelayInvite(device: string, code: string) {
  const dir = directory(device)
  const invite = parseRuntimeRelayInvite(code.trim(), dir.director)
  return { invite, ownerKey: dir.key }
}

export async function importRuntimeRelay(device: string, code: string) {
  const dir = directory(device)
  const invite = parseRuntimeRelayInvite(code.trim(), dir.director)
  const id = `mygorca-${invite.relay.relayHostId}-${randomUUID()}`
  if (
    [...dir.hosts.values()].some((host) => host.connection.hostPublicKeyB64 === invite.publicKeyB64)
  ) {
    throw new Error('Forget the existing host before replacing its authorization')
  }
  const connection = pairedRuntimeConnectionFromOffer({
    ...invite,
    endpoint: runtimeRelayEndpoint(invite.relay)
  })
  const entry = runtimeRelayLinkEntry(connection)
  if (!entry) {
    throw new Error('Invalid Relay endpoint')
  }
  const host = { id, name: invite.relay.relayHostId, connection, entry }
  persist(dir, host)
  dir.hosts.set(id, host)
  await openRuntimeRelay(device, id)
  return { id }
}

function connect(dir: Directory, host: BoundHost) {
  return connectDesktopRelay(
    host,
    {
      entry: () => (active === dir && dir.hosts.get(host.id) === host ? host.entry : undefined),
      save: (next) => {
        if (active !== dir || dir.hosts.get(host.id) !== host) {
          throw new Error('Relay host unbound')
        }
        const { id, name, connection, forwards, suspended } = host
        persist(dir, { id, name, connection, entry: next, forwards, suspended })
        host.entry = next
      }
    },
    {
      onSocketClosed: () => {
        if (active === dir && dir.hosts.get(host.id) === host) {
          host.generation = (host.generation ?? 0) + 1
          host.checking = undefined
          closeRelayForwards(host.id)
        }
      },
      onReady: () => restore(dir, host)
    }
  )
}

export function relayConnection(device: string, id: string) {
  return requireConnectedHost(directory(device), id).connection
}

export function suspendRuntimeRelay(device: string, id: string) {
  const dir = directory(device)
  const host = requireHost(dir, id)
  suspendHost(dir, host, persist, closeHost)
  return true
}

export async function resumeRuntimeRelay(device: string, id: string) {
  const dir = directory(device)
  const host = requireHost(dir, id)
  if (host.suspended) {
    try {
      const { assertCurrent } = await checkLink(dir, host)
      assertCurrent()
      const { name, connection, entry, forwards } = host
      persist(dir, { id, name, connection, entry, forwards })
      host.suspended = false
      restore(dir, host)
    } catch (error) {
      if (active === dir && dir.hosts.get(id) === host && host.suspended) {
        suspendRuntimeRelay(device, id)
      }
      throw error
    }
  }
  return true
}

export async function openRuntimeRelay(device: string, id: string, requiredCapability?: string) {
  return (await verifiedRuntimeRelay(device, id, requiredCapability)).link
}

export function verifiedRuntimeRelay(device: string, id: string, requiredCapability?: string) {
  const dir = directory(device)
  return checkLink(dir, requireConnectedHost(dir, id), requiredCapability)
}

async function checkLink(dir: Directory, host: BoundHost, requiredCapability?: string) {
  const link = (host.link ??= connect(dir, host))
  const generation = host.generation
  const verified = await verifyLink(host, link, RUNTIME_RELAY_CAPABILITY, requiredCapability)
  const assertCurrent = () => {
    if (
      active !== dir ||
      directory(dir.device) !== dir ||
      dir.hosts.get(host.id) !== host ||
      generation !== host.generation ||
      !link.isReady()
    ) {
      throw new Error('Relay authorization changed')
    }
  }
  assertCurrent()
  return { link, ...verified, assertCurrent }
}
