import { snapshotGhEnv } from '../../git/command-runner/hosted-cli/gh-environment'
import { codeHostReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { diagnoseGhAuth, parseAuthStatus } from './auth-diagnose'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(ghExecFileAsync).mockReset()
})

describe('parseAuthStatus', () => {
  it.each([
    [
      'gh 2.40+',
      [
        'ghe.example.com',
        '  ✓ Logged in to ghe.example.com account alice (keyring)',
        '  - Active account: true',
        "  - Token scopes: 'project', 'read:org', 'repo'"
      ],
      [
        {
          host: 'ghe.example.com',
          user: 'alice',
          active: true,
          envToken: null,
          source: 'keyring',
          scopes: ['project', 'read:org', 'repo']
        }
      ]
    ],
    [
      'gh before 2.40',
      [
        'ghe.example.com',
        '  ✓ Logged in to ghe.example.com as alice (GH_ENTERPRISE_TOKEN)',
        '  ✓ Git operations for ghe.example.com configured to use https protocol.',
        '  ✓ Token scopes: project, read:org, repo'
      ],
      [
        {
          host: 'ghe.example.com',
          user: 'alice',
          active: false,
          envToken: 'GH_ENTERPRISE_TOKEN',
          source: 'env',
          scopes: ['project', 'read:org', 'repo']
        }
      ]
    ],
    [
      'a failed login',
      [
        'github.com',
        '  X Failed to log in to github.com account alice (keyring)',
        '  - Active account: true'
      ],
      []
    ]
  ])('reads accounts from %s output', (_label, lines, expected) => {
    expect(parseAuthStatus(lines.join('\n'))).toEqual(expected)
  })

  it.each([
    [
      'a later inactive failed login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: true',
        '  X Failed to log in to github.com account bob (keyring)',
        '  - Active account: false'
      ],
      'github.com',
      'alice',
      true
    ],
    [
      'a later active failed login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: false',
        '  X Failed to log in to github.com using token (GH_TOKEN)',
        '  - Active account: true'
      ],
      'github.com',
      'alice',
      false
    ],
    [
      'a later timed-out login on the same host',
      [
        'github.com',
        '  ✓ Logged in to github.com account alice (keyring)',
        '  - Active account: true',
        '  X Timeout trying to log in to github.com account bob (keyring)',
        '  - Active account: false'
      ],
      'github.com',
      'alice',
      true
    ],
    [
      'metadata under a later host header',
      [
        'ghe.corp',
        '  ✓ Logged in to ghe.corp account bob (keyring)',
        '  - Active account: true',
        'github.com',
        '  - Active account: false'
      ],
      'ghe.corp',
      'bob',
      true
    ]
  ])('does not mutate an earlier account from %s', (_label, lines, host, user, active) => {
    expect(parseAuthStatus(lines.join('\n'))).toEqual([
      { host, user, active, envToken: null, source: 'keyring', scopes: [] }
    ])
  })
})

describe('diagnoseGhAuth', () => {
  it('leaves activeAccount null and reports keyring fallback when the active GH_TOKEN fails', async () => {
    vi.stubEnv('ORCA_SELF_HOSTED', undefined)
    vi.stubEnv('GH_TOKEN', 'ghp_invalid')
    vi.stubEnv('GITHUB_TOKEN', '')
    vi.stubEnv('GH_HOST', '')
    const stdout = [
      'github.com',
      '  X Failed to log in to github.com using token (GH_TOKEN)',
      '  - Active account: true',
      '  - The token in GH_TOKEN is invalid.',
      '',
      '  ✓ Logged in to github.com account alice (keyring)',
      '  - Active account: false',
      "  - Token scopes: 'project', 'read:org', 'repo'"
    ].join('\n')
    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(
      Object.assign(new Error('gh auth status failed'), { stdout, stderr: '' })
    )

    const diag = await diagnoseGhAuth('github.com')

    expect(diag.activeAccount).toBeNull()
    expect(diag.envTokenInProcess).toBe('GH_TOKEN')
    expect(diag.hasKeyringFallback).toBe(true)
    expect(diag.missingScopes).toEqual(['project', 'read:org', 'repo'])
    expect(diag.accounts).toEqual([
      {
        host: 'github.com',
        user: 'alice',
        active: false,
        envToken: null,
        source: 'keyring',
        scopes: ['project', 'read:org', 'repo']
      }
    ])
  })
})

it('does not read or forward GitHub token variables for self-hosted CLI calls or cache keys', () => {
  const env = { GH_HOST: 'ghe.example.com', WSLENV: 'GH_TOKEN/p:PATH/l:github_enterprise_token' }
  for (const name of [
    'GH_TOKEN',
    'github_token',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN'
  ]) {
    Object.defineProperty(env, name, {
      enumerable: true,
      get() {
        throw new Error(`Unexpected access to ${name}`)
      }
    })
  }
  vi.stubEnv('ORCA_SELF_HOSTED', '1')
  try {
    const safe = { GH_HOST: 'ghe.example.com', WSLENV: 'PATH/l' }
    expect(snapshotGhEnv(env)).toEqual(safe)
    expect(codeHostReadExecutionScope({ env })).toEqual(codeHostReadExecutionScope({ env: safe }))
  } finally {
    vi.unstubAllEnvs()
  }
})
