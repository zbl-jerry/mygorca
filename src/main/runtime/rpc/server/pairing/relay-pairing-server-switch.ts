import type { RelayRevokeOutbox } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { DeviceEntry } from './device-entry'
import type { DeviceRegistry } from './device-registry'

export function prepareRelayRevocations(
  registry: DeviceRegistry | null,
  outbox: RelayRevokeOutbox,
  previousDirector: string | null
): DeviceEntry[] {
  if (!registry?.isReadable()) {
    throw new Error('device_registry_unavailable')
  }
  const devices = registry
    .listDevices({ fresh: true })
    .filter(
      (device) =>
        (device.scope === 'mobile' || device.pairingReach === 'relay') && device.relayBinding
    )
  if (!previousDirector) {
    if (
      outbox.hasUnscopedBindings() ||
      devices.some((device) => !device.relayBinding?.relayDirectorUrl)
    ) {
      throw new Error(
        'Restore the previous relay server configuration before switching servers; legacy relay bindings have no known director.'
      )
    }
    return devices
  }
  if (outbox.hasUnscopedBindings()) {
    outbox.bindUnscopedTo(previousDirector)
  }
  return devices.map((device) => {
    const binding = device.relayBinding
    if (!binding || binding.relayDirectorUrl) {
      return device
    }
    const relayBinding = { ...binding, relayDirectorUrl: previousDirector }
    if (!registry.setRelayBinding(device.deviceId, relayBinding)) {
      throw new Error('relay_pairing_cleanup_failed')
    }
    return { ...device, relayBinding }
  })
}
