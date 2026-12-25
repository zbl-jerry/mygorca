import { hasMygo, invokeMygo } from '../../preload-api/mygo'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import type { WebRuntimeClient } from './web-runtime-client'
export const manuallyDisconnectedEnvironmentIds = new Set<string>()
export const relays = new Map<
  string,
  { environment: StoredWebRuntimeEnvironment; client?: WebRuntimeClient }
>()

export function disconnectRelay(id: string): boolean {
  const relay = relays.get(id)
  if (!relay) {
    return false
  }
  relay.client?.close()
  relay.client = undefined
  manuallyDisconnectedEnvironmentIds.add(id)
  return true
}

export async function refreshWebRelays(
  local: StoredWebRuntimeEnvironment,
  isActivePairing: (local: StoredWebRuntimeEnvironment) => boolean
) {
  if (!hasMygo()) {
    return []
  }
  const hosts = await invokeMygo<{ id: string; name: string; suspended?: boolean }[]>('relay.list')
  if (!isActivePairing(local)) {
    throw new Error('Local desktop pairing changed')
  }
  for (const id of relays.keys()) {
    if (!hosts.some((host) => host.id === id)) {
      relays.get(id)?.client?.close()
      manuallyDisconnectedEnvironmentIds.delete(id)
      relays.delete(id)
    }
  }
  return hosts.map(({ id, name, suspended }) => {
    if (!id.startsWith('mygorca-')) {
      throw new Error('Invalid Relay host')
    }
    if (!relays.has(id)) {
      relays.set(id, {
        environment: {
          ...local,
          id,
          name,
          runtimeId: null,
          compatibleEnvironmentIds: undefined,
          hostDescriptor: undefined,
          endpoints: []
        }
      })
    }
    if (suspended) {
      disconnectRelay(id)
    }
    return relays.get(id)!.environment
  })
}
