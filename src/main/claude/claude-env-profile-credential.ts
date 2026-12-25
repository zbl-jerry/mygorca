import type { z } from 'zod'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'
import type { SecretStore } from '../../shared/secure-storage/secret-store'
import { sealedStorageRefusal } from '../orca-profiles/cloud-session/profile-cloud-session-sealing'
import { applyHostProxy } from '../network/execution-host-proxy'
import type { Catalog, Profile, proxy } from './claude-env-profile-schema'
import { readCredential } from './claude-env-profile-validation'

type Proxy = z.infer<typeof proxy>
export type ClaudeProxyLaunch = {
  settings?: NetworkProxySettings | null
  overrides?: Readonly<Record<string, string | undefined>>
}

function proxyRoute(env?: Proxy | null) {
  return JSON.stringify(
    Object.entries(env ?? {}).map(([key, value]) => [
      key,
      key.toLowerCase() === 'no_proxy' ? value : new URL(value ?? '').origin
    ])
  )
}

export function saveClaudeCredential(
  secrets: SecretStore,
  state: Catalog,
  profile: Profile,
  command: { token?: string; proxy?: Proxy | null }
) {
  if (sealedStorageRefusal(secrets) || secrets.mockKeychain?.()) {
    throw new Error('Claude profiles require sealed storage')
  }
  const current = profile.sealed
    ? readCredential(secrets, state.executionHostId, profile, profile.sealed)
    : undefined
  const token = command.token ?? current?.token
  if (!token) {
    throw new Error('Claude profile requires credentials')
  }
  const proxy = command.proxy === undefined ? current?.proxy : (command.proxy ?? undefined)
  if (current && proxyRoute(current.proxy) !== proxyRoute(proxy)) {
    profile.routeRevision++
  }
  profile.credentialVersion++
  profile.sealed = secrets
    .encryptString(
      JSON.stringify({
        id: profile.id,
        host: state.executionHostId,
        version: profile.credentialVersion,
        base: profile.route.ANTHROPIC_BASE_URL,
        token,
        proxy
      })
    )
    .toString('base64')
}

export function applyClaudeCredential(
  secrets: SecretStore,
  state: Catalog,
  profile: Profile,
  env: NodeJS.ProcessEnv,
  launch?: ClaudeProxyLaunch
) {
  if (!profile.sealed || sealedStorageRefusal(secrets)) {
    throw new Error('Claude profiles require sealed storage')
  }
  const credential = readCredential(secrets, state.executionHostId, profile, profile.sealed)
  if (launch || credential.proxy) {
    applyHostProxy(env, launch?.settings, [launch?.overrides ?? {}, credential.proxy ?? {}])
  }
  Object.assign(env, profile.route, { ANTHROPIC_AUTH_TOKEN: credential.token })
}
