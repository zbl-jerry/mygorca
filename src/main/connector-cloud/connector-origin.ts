import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import {
  getOrcaCloudAuthConfig,
  type OrcaCloudAuthConfig
} from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { requiresExplicitCloudServiceUrl } from '../orca-profiles/cloud-auth/profile-cloud-server-preferences'

// The connector's canonical host. connector.onorca.dev still serves the same service, so released
// desktops that default to it keep working.
export const DEFAULT_CONNECTOR_ORIGIN = 'https://connector.orca.dev'

export function resolveConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ?? DEFAULT_CONNECTOR_ORIGIN
}

export function createConnectorAuthReader(
  env: NodeJS.ProcessEnv,
  packaged: boolean
): () => OrcaCloudAuthConfig | null {
  const explicitOrigin = cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged)
  return () => {
    const current = getOrcaCloudAuthConfig()
    return current.configured && !requiresExplicitCloudServiceUrl(current.config, explicitOrigin)
      ? current.config
      : null
  }
}
