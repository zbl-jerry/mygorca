import { selfHosted } from './self-hosted'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  ORCA_CLOUD_TEAM_POLICY_FLAGS,
  isOrcaCloudTeamFeatureBlocked,
  type OrcaCloudTeamFeatureFlag
} from '../../../shared/orca-profiles/orca-cloud-team-policy'

export function useOrcaTeamFeatureBlocked(flag: OrcaCloudTeamFeatureFlag): boolean {
  return useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) =>
      (selfHosted &&
        (flag === ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse ||
          flag === ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse ||
          flag === ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)) ||
      isOrcaCloudTeamFeatureBlocked(orcaProfileAuthStatus, flag)
  )
}
