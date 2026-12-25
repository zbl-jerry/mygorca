import { createHash } from 'node:crypto'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession } from './profile-cloud-session-store'

export function cloudSessionServerKey(config: OrcaCloudAuthConfig): string {
  const endpoints = [
    config.apiBaseUrl,
    config.authorizeEndpoint,
    config.sessionEndpoint,
    config.refreshEndpoint,
    config.capabilitiesEndpoint,
    config.profileEndpoint,
    config.orgEndpoint,
    config.logoutEndpoint,
    config.relayTokenEndpoint,
    config.connectorTokenEndpoint,
    config.relayDirectorUrl,
    config.clientId
  ]
  return createHash('sha256').update(JSON.stringify(endpoints)).digest('hex')
}

export function sessionBelongsToServer(
  session: OrcaCloudSession,
  config: OrcaCloudAuthConfig | null
): boolean {
  // The original issuer of an unbound session cannot be inferred from the current settings.
  return session.serverKey === (config ? cloudSessionServerKey(config) : 'dev')
}
