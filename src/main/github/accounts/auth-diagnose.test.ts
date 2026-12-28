import { describe, expect, it, vi } from 'vitest'
import { snapshotGhEnv } from '../../git/command-runner/hosted-cli/gh-environment'
import { codeHostReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { parseAuthStatus } from './auth-diagnose'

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
