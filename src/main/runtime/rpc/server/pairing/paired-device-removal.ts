import { sharedHostPhoneGrants } from '../../../../bots/shared-with-me/runtime-environment-shared-hosts'
import type { ClientSockets } from '../client-sockets'
import { planDeviceRevocations } from './plan-device-revocations'
import type { DeviceEntry } from './device-entry'
import type { HostPairingIdentity } from './host-pairing-identity'
import type { RelayPairingLink } from './relay-pairing-link'
import type { RevokedCredentialCleanup } from './revoked-credential-cleanup'

type PairedDeviceRemovalHost = {
  identity: Pick<HostPairingIdentity, 'deviceRegistry'>
  credentials: Pick<RevokedCredentialCleanup, 'queueRelayRevoke' | 'queuePushUnregister'>
  relayPairing: Pick<RelayPairingLink, 'demandChanged'>
  sockets: Pick<ClientSockets, 'terminateDevice'>
  forgetNavigationState: (deviceId: string) => void
  /** Settles what only a paired computer leaves behind: its agents' asks and its browser tabs. */
  forgetPairedComputer: (device: DeviceEntry) => void
}

/** Unpairs devices: each goes with everything paired through it, and is cut off at once. */
export class PairedDeviceRemoval {
  constructor(private readonly host: PairedDeviceRemovalHost) {}

  /** False when a Relay revoke could not be saved: nothing is removed then. */
  readonly remove = (roots: readonly DeviceEntry[], acknowledgeSelf = false): boolean => {
    const registry = this.host.identity.deviceRegistry
    if (!registry || roots.length === 0) {
      return registry !== null
    }
    const { plan, revokedIds } = planDeviceRevocations(roots, registry.listDevices({ fresh: true }))
    // Keep cleanup facts in the registry if the Relay outbox cannot accept the revoke.
    for (const device of plan) {
      // Any device Relay admits (a phone, or a computer paired over Relay) loses its credential there.
      if (
        device.relayBinding &&
        !this.host.credentials.queueRelayRevoke(device.relayBinding, acknowledgeSelf)
      ) {
        return false
      }
      if (device.scope === 'mobile') {
        const { deviceId } = device
        this.host.credentials.queuePushUnregister(deviceId, device.pushRegistration)
        // Its keys to agents shared with this computer's account end on their hosts too.
        void sharedHostPhoneGrants().then((phones) => phones?.forgetPhone(deviceId))
      }
    }
    registry.removeDevices(revokedIds)
    const disconnect = () => {
      for (const deviceId of revokedIds) {
        this.host.sockets.terminateDevice(deviceId)
      }
    }
    // Flush the retiring socket's acknowledgement after the registry has refused further calls.
    if (acknowledgeSelf) {
      setImmediate(disconnect)
    } else {
      disconnect()
    }
    for (const device of plan) {
      const { deviceId } = device
      if (device.scope === 'mobile' || device.relayBinding) {
        this.host.relayPairing.demandChanged()
      }
      this.host.forgetNavigationState(deviceId)
      if (device.scope === 'runtime') {
        this.host.forgetPairedComputer(device)
      }
    }
    return true
  }
}
