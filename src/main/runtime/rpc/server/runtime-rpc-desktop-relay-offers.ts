import { randomUUID } from 'node:crypto'
import { encodeRuntimeRelayInvite } from './pairing/runtime-relay-invite'
import { runtimeRelayAccount } from '../../mobile-cloud-relay/authentication/runtime-relay-policy'
import type { PairingCreateOfferResult } from '../../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { pairingUnavailable } from './runtime-rpc-pairing-types'
import type { MobilePairingOffers } from './mobile-pairing-offers'

const RELAY_PROVIDER_INSTALL_WAIT_MS = 15_000

type DesktopRelayOffersHost = Pick<
  ConstructorParameters<typeof MobilePairingOffers>[0],
  | 'getRelayProvider'
  | 'getRelayProviderInstaller'
  | 'getDeviceRegistry'
  | 'getE2EEPublicKey'
  | 'queueRelayDeviceRevoke'
>

export class DesktopRelayOffers {
  constructor(private readonly host: DesktopRelayOffersHost) {}

  async create(rotate: boolean): Promise<PairingCreateOfferResult> {
    const refused = pairingUnavailable(
      'relay_mint_failed',
      'Mygorca Relay requires a signed-in, authorized self-hosted account and an available Relay.'
    )
    const account = runtimeRelayAccount()
    const registry = this.host.getDeviceRegistry()
    const publicKeyB64 = this.host.getE2EEPublicKey()
    if (!account || !registry?.isReadable() || !publicKeyB64) {
      return refused
    }
    const deviceId = randomUUID()
    try {
      const install = this.host.getRelayProviderInstaller()
      if (!this.host.getRelayProvider() && install) {
        await withTimeout(install(), RELAY_PROVIDER_INSTALL_WAIT_MS, undefined)
      }
      const provider = this.host.getRelayProvider()
      if (!provider) {
        return refused
      }
      const { relay, binding } = await provider.createPairingRelay(deviceId)
      let issued = false
      try {
        const current = runtimeRelayAccount()
        if (
          current?.owner !== account.owner ||
          current.profileId !== account.profileId ||
          current.config.relayDirectorUrl !== account.config.relayDirectorUrl ||
          registry !== this.host.getDeviceRegistry() ||
          provider !== this.host.getRelayProvider() ||
          binding.relayDeviceId !== deviceId ||
          binding.ownerIdentityKey !== account.owner ||
          binding.relayDirectorUrl !== account.config.relayDirectorUrl ||
          binding.relayHostId !== relay.relayHostId ||
          publicKeyB64 !== this.host.getE2EEPublicKey()
        ) {
          return refused
        }
        if (rotate) {
          for (const old of registry.listDevices({ fresh: true })) {
            if (
              old.scope === 'runtime' &&
              old.pairingReach === 'relay' &&
              !old.lastSeenAt &&
              old.relayBinding &&
              old.relayBinding.ownerIdentityKey === account.owner &&
              old.relayBinding.relayDirectorUrl === binding.relayDirectorUrl &&
              (!this.host.queueRelayDeviceRevoke(old.relayBinding) ||
                !registry.removeDevice(old.deviceId))
            ) {
              return refused
            }
          }
        }
        const device = registry.addDevice('Mygorca', 'runtime', 'relay', [], {
          deviceId,
          runtimeRelayBinding: binding,
          offerTtlMs: relay.inviteExpiresAt - Date.now()
        })
        const pairingUrl = encodeRuntimeRelayInvite(
          { publicKeyB64, pairedDeviceId: deviceId, deviceToken: device.token, relay },
          account.config.relayDirectorUrl
        )
        provider.onDemandStateChanged?.()
        issued = true
        return {
          available: true,
          scope: 'runtime',
          pairingUrl,
          deviceId,
          endpoint: null,
          webClientUrl: null,
          connectionMode: null,
          qr: null
        }
      } finally {
        if (!issued && this.host.queueRelayDeviceRevoke(binding)) {
          registry.removeDevice(deviceId)
        }
      }
    } catch {
      return refused
    }
  }
}
