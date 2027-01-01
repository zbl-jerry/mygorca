import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import { sealedStorageRefusal } from '../orca-profiles/cloud-session/profile-cloud-session-sealing'
import { applyHostProxy } from '../network/execution-host-proxy'
import type { Catalog, Profile } from './claude-env-profile-schema'
import { readCredential } from './claude-env-profile-validation'

export type ClaudeProxyLaunch = {
  settings?: NetworkProxySettings | null
  overrides?: Readonly<Record<string, string | undefined>>
}

export function saveClaudeCredential(
  secrets: SecretStore,
  state: Catalog,
  profile: Profile,
  command: { apiKey?: string; apiKeyEnv?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY' }
) {
  if (sealedStorageRefusal(secrets) || secrets.mockKeychain?.()) {
    throw new Error('Claude profiles require sealed storage')
  }
  const current = profile.sealed
    ? readCredential(secrets, state.executionHostId, profile, profile.sealed)
    : undefined
  const apiKey = command.apiKey ?? current?.apiKey
  if (!apiKey) {
    throw new Error('Claude profile requires an API key')
  }
  const apiKeyEnv =
    command.apiKeyEnv ?? profile.apiKeyEnv ?? current?.apiKeyEnv ?? 'ANTHROPIC_AUTH_TOKEN'
  profile.apiKeyEnv = apiKeyEnv
  profile.credentialVersion = (profile.credentialVersion ?? 0) + 1
  profile.sealed = secrets
    .encryptString(
      JSON.stringify({
        id: profile.id,
        host: state.executionHostId,
        version: profile.credentialVersion,
        base: profile.route.ANTHROPIC_BASE_URL,
        apiKeyEnv,
        apiKey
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
  if (launch) {
    applyHostProxy(env, launch.settings, [launch.overrides ?? {}])
  }
  Object.assign(env, profile.route, { [credential.apiKeyEnv]: credential.apiKey })
}
