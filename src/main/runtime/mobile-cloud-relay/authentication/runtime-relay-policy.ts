import { runtimeRelayPairingTestSwitchOn } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { RelayDeviceBinding } from '../pairing/relay-revoke-outbox'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getOrcaCloudAuthConfig } from '../../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { isActiveCloudFlagOn } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { readProfileIndex } from '../../../orca-profiles/profile-index-store'
import { getOrcaProfileIndexPath } from '../../../orca-profiles/profile-storage-paths'
import { relayIdentityKey } from './relay-auth-identity'
import type { DeviceEntry } from '../../rpc/server/pairing/device-entry'

export const RUNTIME_RELAY_CAPABILITY = 'selfHosted.runtimeRelay.v1'

export function runtimeRelayAccount() {
  if (
    process.env.ORCA_SELF_HOSTED !== '1' ||
    !isActiveCloudFlagOn('relay.oneLink') ||
    !isActiveCloudFlagOn('relay.use')
  ) {
    return null
  }
  const cloud = getOrcaCloudAuthConfig()
  if (!cloud.configured) {
    return null
  }
  const root = getAppEnvironment().getPath('userData')
  // Authorization must not initialize, repair or migrate a profile.
  const index = readProfileIndex(getOrcaProfileIndexPath(root), 'authorize')
  const profile = index?.profiles.find((item) => item.id === index.activeProfileId)
  const account = profile?.cloud
  if (!profile || !account) {
    return null
  }
  if (
    typeof account.userId !== 'string' ||
    !account.userId ||
    typeof account.cloudProfileId !== 'string' ||
    !account.cloudProfileId ||
    (account.activeOrgId !== undefined && typeof account.activeOrgId !== 'string')
  ) {
    throw new Error('Cannot verify active Relay identity')
  }
  return {
    root,
    profileId: profile.id,
    config: cloud.config,
    owner: relayIdentityKey({
      userId: account.userId,
      profileId: account.cloudProfileId,
      organizationId: account.activeOrgId ?? ''
    })
  }
}

export function isBoundRuntimeRelayDevice(device: DeviceEntry | null | undefined): boolean {
  if (
    device?.scope !== 'runtime' ||
    device.pairingReach !== 'relay' ||
    !device.delegatedBrowser ||
    !device.relayBinding ||
    device.parentDeviceId ||
    device.grants?.length
  ) {
    return false
  }
  const account = runtimeRelayAccount()
  return (
    !!account &&
    device.relayBinding.ownerIdentityKey === account.owner &&
    device.relayBinding.relayDirectorUrl === account.config.relayDirectorUrl &&
    device.relayBinding.relayDeviceId === device.deviceId
  )
}

export function mayRenewRuntimeRelay(
  device: DeviceEntry | null | undefined,
  binding: RelayDeviceBinding
): boolean {
  if (device?.scope !== 'runtime') {
    return false
  }
  if (runtimeRelayPairingTestSwitchOn()) {
    return true
  }
  const original = device.relayBinding
  return (
    !!original &&
    isBoundRuntimeRelayDevice(device) &&
    original.ownerIdentityKey === binding.ownerIdentityKey &&
    original.relayDirectorUrl === binding.relayDirectorUrl &&
    original.relayHostId === binding.relayHostId
  )
}
