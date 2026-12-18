import { isDeviceManaged } from '../managed-policy/managed-policy-state'
import { getMainHttpClient } from '../../network/http-client'
import {
  DEFAULT_CLOUD_SERVER,
  validateCustomCloudServer,
  type CloudServerConnectionTest,
  type CustomCloudServerSettings
} from '../../../shared/settings/custom-cloud-server'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaAccountService } from '../orca-account-service'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { getOrcaCloudAuthConfig, getOrcaPushGatewayUrl } from './profile-cloud-auth-config'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { readFetchResponseJsonWithinLimit } from '../../../shared/network/fetch-response-body'

export function requireCustomCloudServer(
  value: unknown,
  packaged: boolean
): CustomCloudServerSettings {
  const settings = validateCustomCloudServer(value, !packaged)
  if (!settings) {
    throw new Error('invalid_custom_cloud_server')
  }
  if (settings.enabled && packaged && isDeviceManaged()) {
    throw new Error('custom_cloud_server_disabled_by_managed_policy')
  }
  return settings
}

export async function testCloudServerConnection(
  value: unknown,
  packaged: boolean
): Promise<CloudServerConnectionTest> {
  const settings = requireCustomCloudServer(value, packaged)
  const probe = async (url: string, field: 'keys' | 'regions'): Promise<boolean> => {
    try {
      const response = await getMainHttpClient().fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      })
      if (!response.ok) {
        await cancelUnreadResponseBody(response)
        return false
      }
      const body = await readFetchResponseJsonWithinLimit<Record<string, unknown>>(
        response,
        64 * 1024
      )
      return Array.isArray(body?.[field])
    } catch {
      return false
    }
  }
  const probePushHealth = async (origin: string): Promise<boolean> => {
    for (const path of ['/health', '/v1/push/health']) {
      try {
        const response = await getMainHttpClient().fetch(`${origin}${path}`, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000)
        })
        if (!response.ok) {
          await cancelUnreadResponseBody(response)
          continue
        }
        const body = await readFetchResponseJsonWithinLimit<Record<string, unknown>>(
          response,
          64 * 1024
        )
        if (body?.ok === true && typeof body.pushProtocol === 'number') {
          return true
        }
      } catch {
        continue
      }
    }
    return false
  }
  const [relay, auth, push] = await Promise.all([
    probe(`${settings.relayDirectorUrl}/v1/regions`, 'regions'),
    probe(new URL('/.well-known/jwks.json', settings.authServerUrl).toString(), 'keys'),
    settings.pushGatewayUrl ? probePushHealth(settings.pushGatewayUrl) : Promise.resolve(undefined)
  ])
  return push === undefined ? { auth, relay } : { auth, relay, push }
}

type SwitchCloudServerPorts = {
  store: Store
  account: OrcaAccountService
  runtimeRpc: OrcaRuntimeRpcServer
  packaged: boolean
  stopRelay: () => void
  restartRelay: () => void
  restartPush?: () => void
}

export async function switchCloudServer(
  value: unknown,
  ports: SwitchCloudServerPorts
): Promise<CustomCloudServerSettings> {
  const settings = requireCustomCloudServer(value, ports.packaged)
  const previous = ports.store.getSettings().customCloudServer ?? DEFAULT_CLOUD_SERVER
  return ports.account.withCloudServerSwitch(async (serverChanging, signOut) => {
    const oldConfig = getOrcaCloudAuthConfig(process.env, ports.packaged, undefined, previous)
    const nextConfig = getOrcaCloudAuthConfig(process.env, ports.packaged, undefined, settings)
    const oldPushUrl = getOrcaPushGatewayUrl(process.env, ports.packaged, previous)
    const nextPushUrl = getOrcaPushGatewayUrl(process.env, ports.packaged, settings)
    const pushChanged = oldPushUrl !== nextPushUrl
    const unchanged =
      oldConfig.configured && nextConfig.configured
        ? oldConfig.config.apiBaseUrl === nextConfig.config.apiBaseUrl &&
          oldConfig.config.clientId === nextConfig.config.clientId &&
          oldConfig.config.relayDirectorUrl === nextConfig.config.relayDirectorUrl
        : !oldConfig.configured && !nextConfig.configured
    const persist = () =>
      ports.store.updateSettingsAndFlush({ customCloudServer: settings }, { notifyListeners: true })
    if (unchanged) {
      await persist()
      if (pushChanged) {
        ports.restartPush?.()
      }
      return settings
    }
    serverChanging()
    // Stop the installer as well as the broker before awaiting any network or disk work.
    ports.stopRelay()
    try {
      await ports.runtimeRpc.revokeCloudRelayPairings(
        oldConfig.configured ? oldConfig.config.relayDirectorUrl : null
      )
      await signOut()
      await persist()
      return settings
    } finally {
      ports.restartRelay()
      if (pushChanged) {
        ports.restartPush?.()
      }
    }
  })
}
