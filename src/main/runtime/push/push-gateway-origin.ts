import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import type { CustomCloudServerSettings } from '../../../shared/settings/custom-cloud-server'

export function resolvePushGatewayOrigin(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
  saved?: CustomCloudServerSettings
): string {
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
