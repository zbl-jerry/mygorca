import type { CustomCloudServerSettings } from '../../../shared/settings/custom-cloud-server'
import { sessionBelongsToServer } from '../cloud-session/profile-cloud-session-server'
import { getOrcaCloudAuthConfig, isOrcaCloudDevAuthEnabled } from './profile-cloud-auth-config'
import { installCloudServerSettingsReader } from './profile-cloud-server-preferences'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'
import {
  loadDesktopSession,
  readStoredTeamPolicySession
} from '../cloud-session/profile-cloud-session-store'
import { initializeManagedPolicy } from '../managed-policy/managed-policy-state'
import { initializeActiveTeamProfile } from './active-team-capabilities'

export type TeamCapabilitiesLoadStatus = 'known' | 'unknown'

export async function initializeTeamCapabilities(
  userDataPath: string,
  profile: OrcaProfileSummary,
  storeOrManagedPolicy?:
    | { getSettings: () => { customCloudServer?: CustomCloudServerSettings } }
    | ReturnType<typeof initializeManagedPolicy>
): Promise<TeamCapabilitiesLoadStatus> {
  const managedPolicy =
    storeOrManagedPolicy && 'getSettings' in storeOrManagedPolicy
      ? (installCloudServerSettingsReader(
          () => storeOrManagedPolicy.getSettings().customCloudServer
        ),
        initializeManagedPolicy())
      : (storeOrManagedPolicy ?? initializeManagedPolicy())
  await managedPolicy
  const acceptsSession = (session: Parameters<typeof sessionBelongsToServer>[0]): boolean => {
    if (isOrcaCloudDevAuthEnabled()) {
      return sessionBelongsToServer(session, null)
    }
    const auth = getOrcaCloudAuthConfig()
    return auth.configured && sessionBelongsToServer(session, auth.config)
  }
  const finish = initializeActiveTeamProfile(userDataPath, profile, acceptsSession)
  if (!profile.cloud) {
    return 'known'
  }
  const result = await (loadDesktopSession(profile.id, userDataPath) ??
    readStoredTeamPolicySession(profile.id, userDataPath))
  const session = result?.status === 'found' ? result.session : undefined
  finish(session, result?.status === 'unreadable')
  return session && acceptsSession(session) && sessionBelongsToProfile(session, profile.cloud)
    ? 'known'
    : 'unknown'
}
