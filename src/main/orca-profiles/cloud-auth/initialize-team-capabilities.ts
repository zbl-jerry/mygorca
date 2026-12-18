import type { CustomCloudServerSettings } from '../../../shared/settings/custom-cloud-server'
import { sessionBelongsToServer } from '../cloud-session/profile-cloud-session-server'
import { getOrcaCloudAuthConfig, isOrcaCloudDevAuthEnabled } from './profile-cloud-auth-config'
import { installCloudServerSettingsReader } from './profile-cloud-server-preferences'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { readStoredTeamPolicySession } from '../cloud-session/profile-cloud-session-store'
import { initializeManagedPolicy } from '../managed-policy/managed-policy-state'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export async function initializeTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary,
  store: { getSettings: () => { customCloudServer?: CustomCloudServerSettings } }
): Promise<void> {
  installCloudServerSettingsReader(() => store.getSettings().customCloudServer)
  await initializeManagedPolicy()
  const finish = initializeActiveTeamProfile(userDataPath, profile, (session) => {
    if (isOrcaCloudDevAuthEnabled()) {
      return sessionBelongsToServer(session, null)
    }
    const auth = getOrcaCloudAuthConfig()
    return auth.configured && sessionBelongsToServer(session, auth.config)
  })
  if (profile.cloud) {
    finish(await readStoredTeamPolicySession(profile.id, userDataPath))
  }
}
