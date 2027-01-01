import type { RuntimeAccessGrant } from '#shared/remote-runtime/host-catalog/runtime-access-grants'
import type { RuntimePairingReach } from '#shared/remote-runtime/pairing/runtime-pairing-reach'
import type { DeviceEntry } from './device-entry'
import { usesLegacyE2EE } from './device-sighting'
import { getPairingNetworkInterfaces } from './network/pairing-network-interfaces'
import { requestRuntimePairingOffer } from './pairing-offer-requests'
import { RUNTIME_PAIRING_OFFER_TTL_MS } from './pairing-offer-expiry'
import { usesOlderPairingMethod } from './pairing-ticket-exchange'
import type { OrcaRuntimeRpcServer } from '../runtime-rpc'

function toRuntimeAccessGrant(
  device: DeviceEntry,
  devices: readonly DeviceEntry[]
): RuntimeAccessGrant {
  return {
    deviceId: device.deviceId,
    name: device.name,
    createdAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt > 0 ? device.lastSeenAt : null,
    usesLegacyEncryption: usesLegacyE2EE(device),
    ...(usesOlderPairingMethod(device, devices) ? { olderPairingMethod: true as const } : {}),
    // Rows from before single-use links never had a ticket, and theirs still work.
    ...(device.ticketFirstSeenAt !== undefined && device.ticket !== true
      ? { linkUsedUp: true as const }
      : {})
  }
}

export async function listPairingNetworkInterfaces(rpcServer: OrcaRuntimeRpcServer) {
  return {
    interfaces: await getPairingNetworkInterfaces(rpcServer.getNetworkExposureBindHost())
  }
}

export async function requestRuntimePairingUrl(
  rpcServer: OrcaRuntimeRpcServer,
  args?: { address?: string; rotate?: boolean; reach?: RuntimePairingReach }
) {
  const direct = await requestRuntimePairingOffer(rpcServer, {
    address: args?.address,
    rotate: args?.rotate,
    reach: args?.reach,
    offerTtlMs: RUNTIME_PAIRING_OFFER_TTL_MS
  })
  const offer = direct.available ? await rpcServer.withTestRelayInvite(direct) : direct
  if (!offer.available) {
    // Preserve actionable widening failure guidance rather than generic unavailability.
    return offer.reason === 'network_exposure_failed'
      ? { available: false as const, reason: offer.reason, guidance: offer.guidance }
      : { available: false as const }
  }
  return {
    available: true as const,
    pairingUrl: offer.pairingUrl,
    webClientUrl: offer.webClientUrl,
    endpoint: offer.endpoint,
    deviceId: offer.deviceId,
    expiresAt: offer.offerExpiresAt
  }
}

export function listRuntimeAccessGrants(rpcServer: OrcaRuntimeRpcServer): {
  grants: RuntimeAccessGrant[]
} {
  const registry = rpcServer.getDeviceRegistry()
  if (!registry) {
    return { grants: [] }
  }
  // Runtime links are bearer credentials immediately, so unconnected grants must remain revocable.
  const all = registry.listDevices({ fresh: true })
  return {
    grants: all
      // A relayed client's child is its desktop's to manage, and goes with that desktop's grant.
      .filter((d) => d.scope === 'runtime' && d.parentDeviceId === undefined)
      .sort((a, b) => b.pairedAt - a.pairedAt)
      .map((d) => toRuntimeAccessGrant(d, all))
  }
}

export function revokeRuntimeAccessGrant(rpcServer: OrcaRuntimeRpcServer, deviceId: string) {
  const registry = rpcServer.getDeviceRegistry()
  if (!registry) {
    return { revoked: false }
  }
  const revoked = rpcServer.revokeRuntimeAccess(deviceId)
  if (
    !revoked &&
    registry.isReadable() &&
    !registry.listDevices({ fresh: true }).some((device) => device.deviceId === deviceId)
  ) {
    return { revoked: false, alreadyRevoked: true as const }
  }
  return { revoked }
}
