import {
  cleanCloudServiceOrigin,
  isSelfHostedEndpoint
} from '../../../shared/network/cloud-service-url'
import type { CustomCloudServerSettings } from '../../../shared/settings/custom-cloud-server'

export function resolvePushGatewayOrigin(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
  saved?: CustomCloudServerSettings
): string {
  if (env.ORCA_SELF_HOSTED === '1') {
    const value =
      env.ORCA_PUSH_GATEWAY_URL?.trim() ||
      (saved?.enabled && !env.ORCA_RELAY_URL ? saved.pushGatewayUrl : undefined)
    return value && isSelfHostedEndpoint(value) ? (cleanCloudServiceOrigin(value, false) ?? '') : ''
  }
  const fromEnv = cleanCloudServiceOrigin(env.ORCA_PUSH_GATEWAY_URL, !packaged)
  if (fromEnv) {
    return fromEnv
  }
  if (saved?.enabled && saved.pushGatewayUrl) {
    const fromSaved = cleanCloudServiceOrigin(saved.pushGatewayUrl, !packaged)
    if (fromSaved) {
      return fromSaved
    }
  }
  return 'https://push.onorca.dev'
}
