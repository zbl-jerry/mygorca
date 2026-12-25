import type { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RecordEntry } from './desktop-credentials'
export type BoundHost = RecordEntry & {
  link?: RemoteRuntimeSharedControlConnection
  checking?: Promise<{ status: RuntimeStatus; metaRuntimeId?: string; guard: () => void }>
  generation?: number
}
export type Directory = {
  path: string
  key: string
  device: string
  director: string
  hosts: Map<string, BoundHost>
}
type Owner = { valid: () => boolean; close: (clear: boolean) => void }
let owner: Owner | undefined
let reconcile: ((signOut: boolean) => void) | undefined

export function setRelayReconciler(callback?: (signOut: boolean) => void): void {
  reconcile = callback
}

export function setRelayOwner(next?: Owner): void {
  owner = next
}

export function checkRelayOwner(signOut = false): void {
  const current = owner
  if (current && !signOut) {
    try {
      if (current.valid()) {
        return
      }
    } catch {
      // Unreadable identity state must also fence live streams.
    }
  }
  current?.close(false)
  reconcile?.(signOut)
}

export const relayInput = new Map<string, (bytes: Uint8Array) => void>()
export function sendRelayInput(connectionId: string, bytes: Uint8Array): boolean {
  const send = relayInput.get(connectionId)
  if (!send) {
    return false
  }
  send(bytes)
  return true
}

export function requireHost(dir: Directory, id: string) {
  const host = dir.hosts.get(id)
  if (!host) {
    throw new Error('Unknown Relay host')
  }
  return host
}

export function requireConnectedHost(dir: Directory, id: string) {
  const host = requireHost(dir, id)
  if (host.suspended) {
    throw new Error('Relay manually disconnected')
  }
  return host
}

export function suspendHost(
  dir: Directory,
  host: BoundHost,
  persist: (dir: Directory, record: RecordEntry) => void,
  closeHost: (host: BoundHost) => void
) {
  // Rotate both identities so an old restore cannot commit or block a rapid resume.
  const next = {
    id: host.id,
    name: host.name,
    entry: host.entry,
    connection: { ...host.connection },
    forwards: host.forwards?.map((intent) => ({ ...intent })),
    suspended: true
  }
  if (!host.suspended) {
    persist(dir, next)
  }
  dir.hosts.set(host.id, next)
  closeHost(host)
}

export async function verifyLink(
  host: BoundHost,
  link: RemoteRuntimeSharedControlConnection,
  relayCapability: string,
  requiredCapability?: string
) {
  const generation = host.generation
  let guard: () => void = () => {
    throw new Error('Relay status was not dispatched')
  }
  host.checking ??= link
    .request<RuntimeStatus>('status.get', {}, 15000, undefined, undefined, {
      beforeSend: () => {
        guard = link.socketGeneration.captureReady(() => link.isReady())
      }
    })
    .then((response) => {
      if (
        !response.ok ||
        !host.connection.pairedDeviceId ||
        !response.result.capabilities?.includes(relayCapability) ||
        response.result.pairedDeviceId !== host.connection.pairedDeviceId
      ) {
        throw new Error('The remote host does not support this Relay pairing')
      }
      return { status: response.result, metaRuntimeId: response._meta?.runtimeId, guard }
    })
    .finally(() => {
      if (generation === host.generation) {
        host.checking = undefined
      }
    })
  const verified = await host.checking
  if (requiredCapability && !verified.status.capabilities?.includes(requiredCapability)) {
    throw new Error('Unsupported Relay capability')
  }
  if (generation !== host.generation || !link.isReady()) {
    throw new Error('Relay authorization changed')
  }
  return verified
}
