import { deleteHostDeviceToken } from '../host-credentials/host-device-token-store'
import { deleteHostDeviceKey } from '../host-credentials/host-device-key-store'
import {
  clearHostCredentialWriteRevision,
  getHostCredentialWriteRevision
} from '../host-credentials/host-credential-write-revision'
import { readStoredHostProfilesForMutation } from '../host-catalog/host-metadata-store'
import { hostListMutationsSettled } from '../host-catalog/host-list-mutation-queue'
import {
  recordHostCredentialCleanupIntent,
  cancelPendingHostCredentialCleanup
} from '../host-credentials/host-credential-cleanup'
import {
  deleteMobileRelayCredentialBundle,
  readMobileRelayCredentialBundle
} from '../host-credentials/mobile-relay-credential-bundle'
import { deleteMobileRelayDirectUpgradeJournal } from '../transport/relay/mobile-relay-direct-upgrade-journal'

type DeletionDependencies = {
  waitForHostMutations: () => Promise<void>
  hasStoredHost: (hostId: string) => Promise<boolean>
  onDeleted?: (hostId: string) => void
}

export function createUnpairedHostCredentialDeletion(dependencies: DeletionDependencies) {
  function writeRevisionChanged(hostId: string, writeRevision: number): boolean {
    return getHostCredentialWriteRevision(hostId) !== writeRevision
  }

  function assertWriteRevisionUnchanged(hostId: string, writeRevision: number): void {
    if (writeRevisionChanged(hostId, writeRevision)) {
      throw new Error('credential write superseded cleanup')
    }
  }

  async function shouldSkip(hostId: string, writeRevision: number): Promise<boolean> {
    await dependencies.waitForHostMutations()
    if (await dependencies.hasStoredHost(hostId)) {
      return true
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    return false
  }

  return async (hostId: string, writeRevision: number): Promise<void> => {
    if (await shouldSkip(hostId, writeRevision)) {
      return
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    await deleteHostDeviceToken(hostId)
    if (await shouldSkip(hostId, writeRevision)) {
      return
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    await deleteHostDeviceKey(hostId)
    if (await shouldSkip(hostId, writeRevision)) {
      return
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    await deleteMobileRelayCredentialBundle(hostId)
    if (await shouldSkip(hostId, writeRevision)) {
      return
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    await deleteMobileRelayDirectUpgradeJournal(hostId)
    if (await shouldSkip(hostId, writeRevision)) {
      return
    }
    assertWriteRevisionUnchanged(hostId, writeRevision)
    clearHostCredentialWriteRevision(hostId)
    dependencies.onDeleted?.(hostId)
  }
}

async function hasStoredHost(hostId: string): Promise<boolean> {
  return (await readStoredHostProfilesForMutation()).some(({ id }) => id === hostId)
}

const deleteUnpublishedCredentials = createUnpairedHostCredentialDeletion({
  waitForHostMutations: hostListMutationsSettled,
  hasStoredHost
})

export async function discardUnpublishedCredentials(
  hostId: string,
  pendingHash: string
): Promise<void> {
  const revision = getHostCredentialWriteRevision(hostId)
  await hostListMutationsSettled()
  if (await hasStoredHost(hostId)) {
    return
  }
  const bundle = await readMobileRelayCredentialBundle(hostId)
  if (bundle && bundle.current.hash !== pendingHash) {
    return
  }
  await recordHostCredentialCleanupIntent(hostId)
  await deleteUnpublishedCredentials(hostId, revision)
  await cancelPendingHostCredentialCleanup(hostId)
}
