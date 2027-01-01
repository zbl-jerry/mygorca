import {
  listDesktopClaude,
  previewDesktopClaude,
  boundedDesktopResponse
} from '../orcad/mygo-claude'
import {
  claudeSessionIdForOrcaSession,
  claudeSessionIdForRewind
} from './structured/lifecycle/claude-structured-session-id'
import {
  claudeProviderHandle,
  agentSessionProviderHandleKey
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { refuseManagedClaudeResume } from './claude-terminal-route'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import { ClaudeEnvProfiles } from './claude-env-profiles'

const secrets: SecretStore = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(Array.from(Buffer.from(value)).toReversed()),
  decryptString: (cipher) => Buffer.from(Array.from(cipher).toReversed()).toString(),
  describeProtectionGap: () => null,
  describeSealing: () => ({ kind: 'os-keychain' }),
  mockKeychain: () => false
}

const direct = { settings: { hostProxyMode: 'disabled' as const } }

it('keeps CLI-only chat bindings through default changes and restart and fences changed routes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-profiles-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const load = () => new ClaudeEnvProfiles(file, secrets, home)
    const profiles = load()
    const route = { ANTHROPIC_BASE_URL: 'https://a.invalid' }
    const [first] = await profiles.edit({
      op: 'create',
      name: 'A',
      route,
      apiKey: 'key-a'
    })
    await profiles.edit({ op: 'default', id: first.id })
    await profiles.bindNewChat('one')
    const [, second] = await profiles.edit({
      op: 'copy',
      id: first.id,
      name: 'B',
      apiKey: 'key-b'
    })
    expect(second.configured).toBe(true)
    await profiles.edit({
      op: 'update',
      id: second.id,
      route: { ANTHROPIC_BASE_URL: 'https://b.invalid' },
      apiKey: 'key-b2'
    })
    await profiles.edit({ op: 'default', id: second.id })
    await profiles.bindNewChat('two')
    const terminalEnv = {
      ANTHROPIC_AUTH_TOKEN: 'ambient',
      ANTHROPIC_CUSTOM_HEADERS: 'private',
      CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '3',
      CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: '4',
      CLAUDE_CODE_SESSION_ACCESS_TOKEN: 'private',
      CLAUDE_CODE_CLIENT_KEY: 'private',
      CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: 'private',
      ANTHROPIC_FOUNDRY_API_KEY: 'private',
      ANTHROPIC_AWS_API_KEY: 'private',
      CLAUDE_CODE_USE_MANTLE: '1',
      CLAUDE_CODE_USE_ANTHROPIC_AWS: '1',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/example'
    }
    const terminal = await profiles.startTerminal(first.id, terminalEnv, direct)
    expect(terminalEnv).toEqual({ ...route, ANTHROPIC_AUTH_TOKEN: 'key-a' })
    expect(() => refuseManagedClaudeResume(terminal.toUpperCase(), home)).toThrow('profile-bound')
    expect(() => refuseManagedClaudeResume(`/history/${terminal}.jsonl`, home)).toThrow(
      'profile-bound'
    )
    expect(() => refuseManagedClaudeResume(null, home)).toThrow('profile-bound')
    refuseManagedClaudeResume('00000000-0000-4000-8000-000000000000', home)
    await profiles.bindNewChat('pending', first.id, 'a'.repeat(64))
    await load().bindNewChat('pending', first.id, 'a'.repeat(64))
    await expect(profiles.bindNewChat('pending', undefined, 'b'.repeat(64))).rejects.toThrow(
      'another create operation'
    )
    await profiles.inheritChat(
      'pending',
      'partial-fork',
      profiles.resolve('pending'),
      'c'.repeat(64)
    )
    await expect(profiles.bindNewChat('partial-fork', first.id, 'a'.repeat(64))).rejects.toThrow(
      'another create operation'
    )
    await profiles.bindNewChat('explicit', first.id)
    await profiles.bindNewChat('explicit', first.id)
    await expect(profiles.bindNewChat('explicit', second.id)).rejects.toThrow('already bound')
    const restarted = load()
    const a = { ANTHROPIC_API_KEY: 'stale', CLAUDE_CONFIG_DIR: 'wrong' }
    const b = {}
    const initialStamp = restarted.resolve('one', a)
    restarted.resolve('two', b)
    expect(restarted.terminals.route(terminal.toUpperCase())).toEqual(initialStamp)
    expect(() => restarted.terminals.checkAdoption(terminal, 'two')).toThrow('authorized route')
    expect(() => restarted.terminals.checkAdoption(terminal, 'legacy')).toThrow('authorized route')
    await restarted.terminals.adopt(terminal, 'adopted', initialStamp!, 'a'.repeat(64))
    const adopted = load()
    adopted.terminals.checkAdoption(terminal, 'adopted')
    const resumed = {}
    expect(adopted.resolve('adopted', resumed)).toEqual(initialStamp)
    expect(resumed).toEqual(a)
    expect(restarted.resolve('explicit')).toBe(initialStamp)
    await restarted.inheritChat('one', 'fork', initialStamp)
    expect(load().resolve('fork')).toBe(initialStamp)
    await expect(restarted.inheritChat('one', 'two', initialStamp)).rejects.toThrow('route changed')
    await restarted.inheritChat('legacy', 'old-fork', undefined)
    expect(restarted.resolve('old-fork')).toBeUndefined()
    expect(a).toEqual({ ...route, ANTHROPIC_AUTH_TOKEN: 'key-a' })
    expect(b).toEqual({
      ANTHROPIC_BASE_URL: 'https://b.invalid',
      ANTHROPIC_AUTH_TOKEN: 'key-b2'
    })
    expect(restarted.choices()).toEqual([
      { id: first.id, name: 'A', enabled: true, order: 0 },
      { id: second.id, name: 'B', enabled: true, order: 1 }
    ])
    await restarted.edit({
      op: 'update',
      id: first.id,
      route: { ...route, ANTHROPIC_MODEL: 'new' }
    })
    expect(restarted.hasBinding('one')).toBe(true)
    expect(() => restarted.resolve('one', {})).toThrow('route changed')
    expect(() => restarted.terminals.route(terminal)).toThrow('route changed')
    const binding = {
      op: 'bind',
      target: 'chat',
      targetId: 'one',
      id: first.id,
      confirm: true,
      routeRevision: 2
    }
    await expect(restarted.edit({ ...binding, confirm: false })).rejects.toThrow('Invalid')
    await expect(restarted.edit({ ...binding, routeRevision: 1 })).rejects.toThrow('route changed')
    await restarted.edit(binding)
    expect(() => restarted.checkLive('one', initialStamp)).toThrow('Restart')
    await expect(restarted.inheritChat('one', 'stale', initialStamp)).rejects.toThrow(
      'route changed'
    )
    const newStamp = restarted.resolve('one', {})
    restarted.checkLive('one', newStamp)
    expect(() => restarted.automationRoute('job')).toThrow('Select')
    await restarted.edit({ ...binding, target: 'automation', targetId: 'job' })
    await expect(restarted.bindRun('job', 'bad', 'two', false)).rejects.toThrow('routes differ')
    await restarted.bindRun('job', 'good', 'one', false)
    await restarted.bindRun('job', 'fresh', 'three', true)
    expect(load().automationRoute('job', 'three')).toEqual(newStamp)
    expect((await restarted.list())[0].references).toContain('run:good')
    await restarted.bindTerminalRun('job', 'pty1', newStamp!)
    await load().bindTerminalRun('job', 'pty2', newStamp!, 'pty1')
    const child = {}
    const automated = await restarted.startTerminal(
      { automationId: 'job', runId: 'pty2' },
      child,
      direct
    )
    expect(load().terminals.route(automated)).toEqual(newStamp)
    expect(child).toEqual({
      ...route,
      ANTHROPIC_MODEL: 'new',
      ANTHROPIC_AUTH_TOKEN: 'key-a'
    })
    await restarted.edit({ ...binding, target: 'automation', targetId: 'job', id: second.id })
    expect(() => restarted.checkTerminalRun('job', 'pty2')).toThrow('route changed')
    await expect(
      restarted.bindTerminalRun('job', 'pty3', restarted.automationRoute('job')!, 'pty2')
    ).rejects.toThrow('routes differ')
    await expect(restarted.bindRun('job', 'good', 'two', false)).rejects.toThrow('route changed')
    const original = readFileSync(file, 'utf8')
    const damaged = JSON.parse(original)
    delete damaged.bindings['chat:one']
    writeFileSync(file, JSON.stringify(damaged))
    const incomplete = load()
    expect(() => incomplete.hasBinding('one')).toThrow('binding missing')
    expect(incomplete.hasBinding('legacy')).toBe(false)
    expect(() => incomplete.resolve('one', {})).toThrow('binding missing')
    await expect(incomplete.bindNewChat('one')).rejects.toThrow('binding missing')
    expect(incomplete.resolve('legacy', {})).toBeUndefined()
    rmSync(file)
    const missing = load()
    expect(() => missing.hasBinding('two')).toThrow('binding missing')
    expect(() => missing.terminals.route(terminal)).toThrow('binding missing')
    await expect(missing.bindNewChat('new', first.id)).rejects.toThrow('Unknown')
    await expect(missing.bindNewChat('one')).rejects.toThrow('binding missing')
    expect(() => missing.resolve('two', {})).toThrow('binding missing')
    expect(() => missing.automationRoute('job')).toThrow('binding missing')
    expect(missing.resolve('legacy', {})).toBeUndefined()
    writeFileSync(file, original)
    expect(load().resolve('one')).toEqual(newStamp)
    mkdirSync(join(home, '.claude', 'settings.json'), { recursive: true })
    const cliEnv = { CLAUDE_CODE_OAUTH_TOKEN: 'ambient' }
    restarted.resolve('two', cliEnv)
    expect(cliEnv).toEqual({
      ANTHROPIC_BASE_URL: 'https://b.invalid',
      ANTHROPIC_AUTH_TOKEN: 'key-b2'
    })
    const release = restarted.track('chat:two', second.id, process.pid)
    await restarted.edit({ op: 'update', id: second.id, enabled: false })
    expect((await load().list()).find((p) => p.id === second.id)?.running).toEqual(['chat:two'])
    await release()
    expect((await restarted.list()).find((p) => p.id === second.id)?.running).toEqual([])
    expect(() => restarted.resolve('two')).toThrow('disabled')
    await restarted.edit({ op: 'delete', id: second.id, confirm: true })
    expect(() => restarted.resolve('two')).toThrow('removed')
    expect(restarted.recovery(['two'])).toMatchObject([
      { sessionId: 'two', route: { ANTHROPIC_BASE_URL: 'https://b.invalid' } }
    ])
    await load().bindNewChat('after-default-deletion')
    expect(restarted.resolve('after-default-deletion')).toBeUndefined()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('rejects secret-bearing profile commands and never reuses a legacy credential or route', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-legacy-'))
  try {
    const file = join(home, 'claude-env-routes.json')
    const legacy = join(home, 'claude-env-profiles.json')
    const profiles = new ClaudeEnvProfiles(file, secrets, home)
    const id = '00000000-0000-4000-8000-000000000001'
    const route = { ANTHROPIC_BASE_URL: 'https://gateway.invalid' }
    const old = JSON.stringify({
      version: 1,
      executionHostId: id,
      defaultId: id,
      previousRoutes: { archived: { ANTHROPIC_BASE_URL: 'https://a.invalid/path name?' } },
      bindings: { 'chat:old': { executionHostId: id, claudeEnvProfileId: id, routeRevision: 1 } },
      profiles: [
        {
          id,
          name: 'old',
          enabled: true,
          order: 0,
          routeRevision: 1,
          route,
          credentialVersion: 1,
          sealed: 'old-opaque-ciphertext'
        }
      ]
    })
    writeFileSync(legacy, old)
    const create = { op: 'create', name: 'A', route }
    for (const input of [
      { ...create, token: 'private' },
      { ...create, route: { ...route, ANTHROPIC_API_KEY: 'private' } },
      { ...create, route: { ANTHROPIC_BASE_URL: 'https://user:private@gateway.invalid' } },
      { op: 'update', id, token: 'private' },
      { op: 'update', id, proxy: { HTTPS_PROXY: 'https://user:private@gateway.invalid' } }
    ]) {
      await expect(profiles.edit(input)).rejects.toThrow('Invalid Claude profile command')
      expect(() => previewDesktopClaude(JSON.stringify(input), profiles)).toThrow(
        'Invalid Claude profile fields'
      )
    }
    expect(profiles.choices()).toEqual([{ id, name: 'old', enabled: false, order: 0 }])
    expect(() => profiles.resolve('old', {})).toThrow('Legacy Claude profile')
    await expect(profiles.bindNewChat('new')).rejects.toThrow('Legacy Claude profile')
    await expect(profiles.startTerminal(id, {}, direct)).rejects.toThrow('Legacy Claude profile')
    await profiles.edit({ op: 'default', id: null })
    await profiles.bindNewChat('unbound')
    expect(profiles.resolve('unbound')).toBeUndefined()
    const [, copy] = await profiles.edit({
      op: 'copy',
      id,
      name: 'trusted',
      apiKey: 'new-key'
    })
    expect(readFileSync(legacy, 'utf8')).toBe(old)
    expect(readFileSync(file, 'utf8')).not.toContain('old-opaque-ciphertext')
    const written = JSON.parse(readFileSync(file, 'utf8'))
    expect(written.profiles.find((p: { id: string }) => p.id === id)).not.toHaveProperty('sealed')
    expect(copy.configured).toBe(true)
    expect(() => profiles.resolve('old', {})).toThrow('Legacy Claude profile')
    await profiles.edit({
      op: 'bind',
      id: copy.id,
      target: 'chat',
      targetId: 'old',
      routeRevision: 1,
      confirm: true
    })
    const env = { ANTHROPIC_AUTH_TOKEN: 'ambient', HTTP_PROXY: 'stale' }
    profiles.resolve('old', env, direct)
    expect(env).toEqual({ ...route, ANTHROPIC_AUTH_TOKEN: 'new-key' })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('recovers only the confirmed adopted chat after its terminal profile is removed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-adoption-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const load = () => new ClaudeEnvProfiles(file, secrets, home)
    const profiles = load()
    const create = (name: string) =>
      profiles.edit({
        op: 'create',
        name,
        route: { ANTHROPIC_BASE_URL: `https://${name}.invalid` },
        apiKey: `key-${name}`
      })
    const [first] = await create('first')
    const [, second] = await create('second')
    const terminal = await profiles.startTerminal(first.id, {}, direct)
    const other = await profiles.startTerminal(first.id, {}, direct)
    const stamp = profiles.terminals.route(terminal)!
    await profiles.terminals.adopt(terminal, 'chat', stamp, 'a'.repeat(64))
    await profiles.terminals.adopt(terminal, 'sibling', stamp, 'b'.repeat(64))
    await profiles.bindNewChat('legacy', first.id, 'c'.repeat(64))
    await profiles.edit({ op: 'delete', id: first.id, confirm: true })
    const bind = { op: 'bind', target: 'chat', targetId: 'chat', id: second.id, routeRevision: 1 }
    await expect(profiles.edit({ ...bind, confirm: false })).rejects.toThrow('Invalid')
    expect(() => load().terminals.checkAdoption(terminal, 'chat')).toThrow('removed')
    await expect(load().edit({ ...bind, confirm: true, terminalId: other })).rejects.toThrow(
      'session changed'
    )
    await load().edit({ ...bind, confirm: true })
    await load().edit({ ...bind, targetId: 'legacy', terminalId: terminal, confirm: true })
    load().terminals.checkAdoption(terminal, 'legacy')
    const resumed = load()
    resumed.terminals.checkAdoption(terminal.toUpperCase(), 'chat')
    const env = {}
    resumed.resolve('chat', env)
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://second.invalid' })
    const original = claudeProviderHandle(terminal, null)
    const rewind = claudeSessionIdForRewind('chat', 'rewind-1')
    const clear = claudeSessionIdForOrcaSession('chat', 'clear-1')
    const rewound = {
      sessionId: 'chat',
      providerHandleChain: [
        { handle: original, origin: 'adopted' as const },
        {
          handle: claudeProviderHandle(rewind, null),
          origin: 'forked' as const,
          forkedFromKey: agentSessionProviderHandleKey(original)
        }
      ]
    }
    const cleared = {
      sessionId: 'chat',
      providerHandleChain: [],
      providerContextBoundary: { operationId: 'clear-1' }
    }
    load().terminals.checkAdoption(rewind, 'chat', rewound)
    load().terminals.checkAdoption(clear, 'chat', cleared)
    load().terminals.checkAdoption(clear, 'chat', {
      ...cleared,
      providerHandleChain: [{ handle: claudeProviderHandle(clear, null), origin: 'created' }]
    })
    expect(() => load().terminals.checkAdoption(other, 'chat', rewound)).toThrow()
    expect(() => load().terminals.checkAdoption(rewind, 'chat', cleared)).toThrow()
    expect(() => resumed.terminals.checkAdoption(other, 'chat')).toThrow()
    expect(() => resumed.terminals.checkAdoption(terminal, 'sibling')).toThrow()
    expect(() => resumed.terminals.route(terminal)).toThrow('removed')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('rejects a queued desktop rename after a gateway change', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-approval-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const profiles = new ClaudeEnvProfiles(file, secrets, home)
    const [{ id }] = await profiles.edit({
      op: 'create',
      name: 'A',
      route: { ANTHROPIC_BASE_URL: 'https://a.invalid' },
      apiKey: 'key-a'
    })
    const rename = { op: 'update', id, name: 'approved-for-a' }
    const arg = JSON.stringify(rename)
    const approved = previewDesktopClaude(arg, profiles)
    const queued = profiles.edit(rename, () => {
      if (previewDesktopClaude(arg, profiles).revision !== approved.revision) {
        throw new Error('Stale approval')
      }
    })
    const state = JSON.parse(readFileSync(file, 'utf8'))
    state.profiles[0].route.ANTHROPIC_BASE_URL = 'https://b.invalid'
    state.profiles[0].routeRevision++
    writeFileSync(file, JSON.stringify(state))
    await expect(queued).rejects.toThrow('Stale approval')
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(state))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('pages a large profile without splitting Unicode or emitting oversized desktop frames', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-pages-'))
  try {
    const file = join(home, 'profiles.json')
    const profiles = new ClaudeEnvProfiles(file, secrets, home)
    const id = '00000000-0000-4000-8000-000000000001'
    const binding = { executionHostId: id, claudeEnvProfileId: id, routeRevision: 1 }
    const bindings = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`chat:${i}${'🌐'.repeat(50)}`, binding])
    )
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        executionHostId: id,
        defaultId: null,
        bindings,
        profiles: [
          {
            id,
            name: 'A',
            enabled: true,
            order: 0,
            routeRevision: 1,
            auth: 'cli',
            route: { ANTHROPIC_BASE_URL: 'https://a.invalid' }
          }
        ]
      })
    )
    await expect(listDesktopClaude('', profiles)).rejects.toThrow('too large')
    const { detail } = previewDesktopClaude(
      JSON.stringify({ op: 'delete', id, confirm: true }),
      profiles
    )
    expect(() => boundedDesktopResponse({ ticket: 'test', detail })).toThrow('too large')
    let request = JSON.stringify({ offset: 0 })
    let json = ''
    while (request) {
      const page = await listDesktopClaude(request, profiles)
      if (!('chunk' in page)) {
        throw new Error('Missing page')
      }
      expect(Buffer.byteLength(JSON.stringify({ id: 1, ok: true, value: page }))).toBeLessThan(
        65536
      )
      json += Buffer.from(page.chunk).toString()
      request =
        page.next === null ? '' : JSON.stringify({ offset: page.next, revision: page.revision })
    }
    expect(JSON.parse(json)).toEqual(await profiles.list())
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
