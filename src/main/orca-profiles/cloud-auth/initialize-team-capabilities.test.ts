import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { cloudSessionServerKey } from '../cloud-session/profile-cloud-session-server'
import { getOrcaCloudSessionPath } from '../cloud-session/profile-cloud-session-store'
import { isActiveCloudFlagOn } from './active-team-capabilities'
import { initializeTeamCapabilities } from './initialize-team-capabilities'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { installCloudServerSettingsReader } from './profile-cloud-server-preferences'

it('projects disk capabilities only when their issuer matches the server settings loaded at startup', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-team-policy-'))
  const previous = {
    enabled: true,
    authServerUrl: 'https://previous.example.test',
    clientId: 'orca-desktop',
    relayDirectorUrl: 'https://previous.example.test'
  }
  const current = {
    ...previous,
    authServerUrl: 'https://current.example.test',
    relayDirectorUrl: 'https://current.example.test'
  }
  const cloud = { userId: 'user', cloudProfileId: 'cloud', email: 'user@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  const config = getOrcaCloudAuthConfig({}, false, false, previous)
  if (!config.configured) {
    throw new Error('Test issuer should be configured')
  }
  try {
    vi.stubEnv('ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION', '1')
    const sessionPath = getOrcaCloudSessionPath(profile.id, root)
    await mkdir(path.dirname(sessionPath), { recursive: true })
    await writeFile(
      sessionPath,
      JSON.stringify({
        version: 1,
        format: 'dev-plaintext-v1',
        session: {
          serverKey: cloudSessionServerKey(config.config),
          accessToken: 'access',
          refreshToken: 'refresh',
          expiresAt: 2000,
          identity: cloud,
          capabilities: { flags: { privatePolicyFlag: true }, refreshedAt: 1000 }
        }
      })
    )
    await initializeTeamCapabilities(root, profile, {
      getSettings: () => ({ customCloudServer: previous })
    })
    expect(isActiveCloudFlagOn('privatePolicyFlag')).toBe(true)
    await initializeTeamCapabilities(root, profile, {
      getSettings: () => ({ customCloudServer: current })
    })
    expect(isActiveCloudFlagOn('privatePolicyFlag')).toBe(false)
  } finally {
    installCloudServerSettingsReader(() => undefined)
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
