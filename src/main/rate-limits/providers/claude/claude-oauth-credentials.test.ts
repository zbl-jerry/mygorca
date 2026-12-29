import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  parseClaudeOAuthCredentialsJson,
  readClaudeOAuthCredentials
} from './claude-oauth-credentials'

it('marks cleared subscription records separately from empty credentials', () => {
  const clearedSubscription = parseClaudeOAuthCredentialsJson(
    JSON.stringify({
      claudeAiOauth: {
        accessToken: '',
        refreshToken: '',
        expiresAt: 0,
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x'
      }
    }),
    'credentials-file'
  )
  const empty = parseClaudeOAuthCredentialsJson(JSON.stringify({}), 'credentials-file')
  expect(clearedSubscription.token).toBeNull()
  expect(clearedSubscription.hasSubscriptionRecord).toBe(true)
  expect(clearedSubscription.planType).toBe('max_20x')
  expect(empty.hasSubscriptionRecord).toBeUndefined()
})

it('keeps only signed-in mcpOAuth server identities and never their secrets', () => {
  const result = parseClaudeOAuthCredentialsJson(
    JSON.stringify({
      mcpOAuth: {
        'home-assistant|abc123': {
          serverName: 'home-assistant',
          serverUrl: 'https://ha.local/api/mcp',
          accessToken: 'secret-access-token',
          refreshToken: 'secret-refresh-token',
          expiresAt: 1_800_000_000_000,
          clientId: 'secret-client-id',
          clientSecret: 'secret-client-secret'
        },
        'registered-only|def456': {
          serverName: 'registered-only',
          serverUrl: 'https://registered.example/mcp',
          accessToken: '',
          clientId: 'secret-dcr-client-id'
        },
        'malformed|000': ['secret-array-entry']
      }
    }),
    'credentials-file'
  )

  expect(result.mcpOAuthServers).toEqual([
    {
      name: 'home-assistant',
      url: 'https://ha.local/api/mcp',
      hasRefreshToken: true,
      expiresAt: 1_800_000_000_000
    }
  ])
  expect(result.unavailable).toBeUndefined()
  expect(JSON.stringify(result)).not.toMatch(/secret-/)
})

// Keep this fixture isolated even on a Mac with a real Claude login.
vi.mock('../../../claude-accounts/runtime-auth/keychain', () => ({
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))

it('does not import a Claude login from the credentials file in self-hosted mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-private-'))
  vi.stubEnv('ORCA_SELF_HOSTED', '1')
  try {
    await writeFile(
      join(dir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'fixture', refreshToken: 'private' }
      })
    )
    expect(await readClaudeOAuthCredentials({ credentialsFileConfigDir: dir })).toEqual({
      source: 'none',
      token: null,
      hasRefreshableCredentials: false,
      unavailable: true
    })
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})
