import { cleanCloudServiceOrigin, cleanCloudServiceUrl } from '../network/cloud-service-url'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type CustomCloudServerSettings = {
  enabled: boolean
  authServerUrl: string
  clientId: string
  relayDirectorUrl: string
  pushGatewayUrl?: string
}

export const DEFAULT_CLOUD_SERVER: CustomCloudServerSettings = {
  enabled: false,
  authServerUrl: 'https://login.onorca.dev',
  clientId: 'orca-desktop',
  relayDirectorUrl: 'https://relay.onorca.dev'
}

export function validateCustomCloudServer(
  value: unknown,
  allowLoopbackHttp: boolean
): CustomCloudServerSettings | null {
  if (!isRecord(value)) {
    return null
  }
  const candidate = value
  if (typeof candidate.enabled !== 'boolean') {
    return null
  }
  const authServerUrl =
    typeof candidate.authServerUrl === 'string'
      ? cleanCloudServiceUrl(candidate.authServerUrl, allowLoopbackHttp)
      : null
  const relayDirectorUrl =
    typeof candidate.relayDirectorUrl === 'string'
      ? cleanCloudServiceOrigin(candidate.relayDirectorUrl, allowLoopbackHttp)
      : null
  const clientId = typeof candidate.clientId === 'string' ? candidate.clientId.trim() : ''
  if (!authServerUrl || !relayDirectorUrl || !clientId || clientId.length > 256) {
    return null
  }
  let pushGatewayUrl: string | undefined
  if (candidate.pushGatewayUrl !== undefined && candidate.pushGatewayUrl !== null) {
    if (typeof candidate.pushGatewayUrl !== 'string') {
      return null
    }
    const trimmedPush = candidate.pushGatewayUrl.trim()
    if (trimmedPush) {
      const cleanedPush = cleanCloudServiceOrigin(trimmedPush, allowLoopbackHttp)
      if (!cleanedPush) {
        return null
      }
      const push = new URL(cleanedPush)
      if (push.username || push.password) {
        return null
      }
      pushGatewayUrl = cleanedPush
    }
  }
  const auth = new URL(authServerUrl)
  const relay = new URL(relayDirectorUrl)
  if (
    auth.pathname !== '/' ||
    auth.username ||
    auth.password ||
    auth.search ||
    auth.hash ||
    relay.username ||
    relay.password
  ) {
    return null
  }
  return {
    enabled: candidate.enabled,
    authServerUrl,
    clientId,
    relayDirectorUrl,
    ...(pushGatewayUrl ? { pushGatewayUrl } : {})
  }
}

export type CloudServerConnectionTest = {
  auth: boolean
  relay: boolean
  push?: boolean
}

export type CloudServerSettingsState = {
  settings: CustomCloudServerSettings
  allowLoopbackHttp: boolean
  environmentOverrides: boolean
  managedPinned: boolean
}

export type CustomCloudServerGlobalSettings = {
  customCloudServer?: CustomCloudServerSettings
}
