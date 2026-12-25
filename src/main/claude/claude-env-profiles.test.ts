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
} from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { refuseManagedClaudeResume } from './claude-terminal-route'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { createOrcadSecretStore } from '../orcad/credentials/orcad-secret-store'
import { ClaudeEnvProfiles } from './claude-env-profiles'

it('keeps sealed chat bindings through default changes, rotation and restart and fences changed routes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-profiles-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const load = async () => {
      const store = createOrcadSecretStore(() => {})
      await store.prepare({
        keyDir: home,
        machineIdentity: () => 'test-execution-host',
        legacyKeyring: null,
        env: {}
      })
      return new ClaudeEnvProfiles(file, store, home)
    }
    const profiles = await load()
    const route = { ANTHROPIC_BASE_URL: 'https://a.invalid' }
    const [first] = await profiles.edit({
      op: 'create',
      name: 'A',
      token: 'synthetic-secret-a',
      route
    })
    await profiles.edit({ op: 'default', id: first.id })
    await profiles.bindNewChat('one')
    const [, second] = await profiles.edit({ op: 'copy', id: first.id, name: 'B' })
    expect(second.configured).toBe(false)
    await profiles.edit({
      op: 'update',
      id: second.id,
      route: { ANTHROPIC_BASE_URL: 'https://b.invalid' },
      token: 'synthetic-secret-b'
    })
    await profiles.edit({ op: 'default', id: second.id })
    await profiles.bindNewChat('two')
    const terminalEnv = {}
    const terminal = await profiles.startTerminal(first.id, terminalEnv, {})
    expect(terminalEnv).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://a.invalid',
      ANTHROPIC_AUTH_TOKEN: 'synthetic-secret-a'
    })
    expect(() => refuseManagedClaudeResume(terminal.toUpperCase(), home)).toThrow('profile-bound')
    expect(() => refuseManagedClaudeResume(`/history/${terminal}.jsonl`, home)).toThrow(
      'profile-bound'
    )
    expect(() => refuseManagedClaudeResume(null, home)).toThrow('profile-bound')
    refuseManagedClaudeResume('00000000-0000-4000-8000-000000000000', home)
    await profiles.bindNewChat('pending', first.id, 'a'.repeat(64))
    await (await load()).bindNewChat('pending', first.id, 'a'.repeat(64))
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
    await profiles.edit({ op: 'update', id: first.id, token: 'synthetic-secret-rotated' })
    const restarted = await load()
    const a = { ANTHROPIC_API_KEY: 'stale', CLAUDE_CONFIG_DIR: 'wrong' }
    const b = {}
    const initialStamp = restarted.resolve('one', a)
    restarted.resolve('two', b)
    expect(restarted.terminals.route(terminal.toUpperCase())).toEqual(initialStamp)
    expect(() => restarted.terminals.checkAdoption(terminal, 'two')).toThrow('authorized route')
    expect(() => restarted.terminals.checkAdoption(terminal, 'legacy')).toThrow('authorized route')
    await restarted.terminals.adopt(terminal, 'adopted', initialStamp!, 'a'.repeat(64))
    const adopted = await load()
    adopted.terminals.checkAdoption(terminal, 'adopted')
    const resumed = {}
    expect(adopted.resolve('adopted', resumed)).toEqual(initialStamp)
    expect(resumed).toEqual(a)
    expect(restarted.resolve('explicit')).toBe(initialStamp)
    await restarted.inheritChat('one', 'fork', initialStamp)
    expect((await load()).resolve('fork')).toBe(initialStamp)
    await expect(restarted.inheritChat('one', 'two', initialStamp)).rejects.toThrow('route changed')
    await restarted.inheritChat('legacy', 'old-fork', undefined)
    expect(restarted.resolve('old-fork')).toBeUndefined()
    expect(a).toEqual({
      ANTHROPIC_BASE_URL: 'https://a.invalid',
      ANTHROPIC_AUTH_TOKEN: 'synthetic-secret-rotated'
    })
    expect(b).toEqual({
      ANTHROPIC_BASE_URL: 'https://b.invalid',
      ANTHROPIC_AUTH_TOKEN: 'synthetic-secret-b'
    })
    expect(restarted.choices()).toEqual([
      { id: first.id, name: 'A', enabled: true, order: 0 },
      { id: second.id, name: 'B', enabled: true, order: 1 }
    ])
    expect(JSON.stringify(restarted.list())).not.toContain('synthetic-secret')
    expect(readFileSync(file, 'utf8')).not.toContain('synthetic-secret')
    await restarted.edit({
      op: 'update',
      id: first.id,
      route: { ...route, ANTHROPIC_MODEL: 'new' }
    })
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
    expect((await load()).automationRoute('job', 'three')).toEqual(newStamp)
    expect(restarted.list()[0].references).toContain('run:good')
    await restarted.bindTerminalRun('job', 'pty1', newStamp!)
    await (await load()).bindTerminalRun('job', 'pty2', newStamp!, 'pty1')
    const child = {}
    const automated = await restarted.startTerminal(
      { automationId: 'job', runId: 'pty2' },
      child,
      {}
    )
    expect((await load()).terminals.route(automated)).toEqual(newStamp)
    expect(child).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'synthetic-secret-rotated' })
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
    const incomplete = await load()
    expect(() => incomplete.resolve('one', {})).toThrow('binding missing')
    await expect(incomplete.bindNewChat('one')).rejects.toThrow('binding missing')
    expect(incomplete.resolve('legacy', {})).toBeUndefined()
    rmSync(file)
    const missing = await load()
    expect(() => missing.terminals.route(terminal)).toThrow('binding missing')
    await expect(missing.bindNewChat('new', first.id)).rejects.toThrow('Unknown')
    await expect(missing.bindNewChat('one')).rejects.toThrow('binding missing')
    expect(() => missing.resolve('two', {})).toThrow('binding missing')
    expect(() => missing.automationRoute('job')).toThrow('binding missing')
    expect(missing.resolve('legacy', {})).toBeUndefined()
    writeFileSync(file, original)
    expect((await load()).resolve('one')).toEqual(newStamp)
    mkdirSync(join(home, '.claude'))
    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'private' } })
    )
    expect(() => restarted.resolve('two', {})).toThrow(
      'Conflicting ~/.claude/settings.json env: ANTHROPIC_AUTH_TOKEN'
    )
    const release = restarted.track('chat:two', second.id, process.pid)
    await restarted.edit({ op: 'update', id: second.id, enabled: false })
    expect((await load()).list().find((p) => p.id === second.id)?.running).toEqual(['chat:two'])
    release()
    expect(restarted.list().find((p) => p.id === second.id)?.running).toEqual([])
    expect(() => restarted.resolve('two')).toThrow('disabled')
    await restarted.edit({ op: 'delete', id: second.id, confirm: true })
    expect(() => restarted.resolve('two')).toThrow('removed')
    expect(restarted.recovery(['two'])).toMatchObject([
      { sessionId: 'two', route: { ANTHROPIC_BASE_URL: 'https://b.invalid' } }
    ])
    await (await load()).bindNewChat('after-default-deletion')
    expect(restarted.resolve('after-default-deletion')).toBeUndefined()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('isolates sealed profile proxies, respects overrides and fences changed proxy routes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-proxies-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const store = createOrcadSecretStore(() => {})
    await store.prepare({
      keyDir: home,
      machineIdentity: () => 'test-host',
      legacyKeyring: null,
      env: {}
    })
    const profiles = new ClaudeEnvProfiles(file, store, home)
    const settings = { hostProxyMode: 'manual' as const, httpProxyUrl: 'http://host.invalid' }
    for (const name of ['one', 'two']) {
      const list = await profiles.edit({
        op: 'create',
        name,
        token: name,
        route: { ANTHROPIC_BASE_URL: 'https://gateway.invalid' },
        proxy: { ALL_PROXY: `http://user:synthetic-password@${name}.invalid` }
      })
      await profiles.bindNewChat(name, list.at(-1)!.id)
    }
    const [first] = profiles.list()
    expect(JSON.stringify(profiles.list()) + readFileSync(file, 'utf8')).not.toContain(
      'synthetic-password'
    )
    await expect(
      profiles.edit({
        op: 'update',
        id: first.id,
        route: { ANTHROPIC_BASE_URL: 'https://different.invalid' },
        token: 'changed'
      })
    ).rejects.toThrow('Specify the proxy')
    await profiles.edit({ op: 'update', id: first.id, token: 'rotated' })
    const a = { HTTP_PROXY: 'stale' },
      b = { HTTP_PROXY: 'stale' }
    profiles.resolve('one', a, {
      settings,
      overrides: { https_proxy: 'http://explicit.invalid' }
    })
    profiles.resolve('two', b, { settings })
    expect(a).toMatchObject({
      http_proxy: 'http://user:synthetic-password@one.invalid',
      HTTPS_PROXY: 'http://explicit.invalid',
      ANTHROPIC_AUTH_TOKEN: 'rotated'
    })
    expect(b).toMatchObject({ HTTPS_PROXY: 'http://user:synthetic-password@two.invalid' })
    profiles.resolve('two', b, { settings: { hostProxyMode: 'disabled' } })
    expect(b).toEqual({
      ANTHROPIC_BASE_URL: 'https://gateway.invalid',
      ANTHROPIC_AUTH_TOKEN: 'two'
    })
    await profiles.edit({
      op: 'update',
      id: first.id,
      proxy: { ALL_PROXY: 'http://user:rotated@one.invalid' }
    })
    expect(profiles.resolve('one')).toBeDefined()
    await profiles.edit({ op: 'update', id: first.id, proxy: null })
    expect(() => profiles.resolve('one')).toThrow('route changed')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('recovers only the confirmed adopted chat after its terminal profile is removed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-adoption-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const store = createOrcadSecretStore(() => {})
    await store.prepare({
      keyDir: home,
      machineIdentity: () => 'test-host',
      legacyKeyring: null,
      env: {}
    })
    const load = () => new ClaudeEnvProfiles(file, store, home)
    const profiles = load()
    const create = (name: string) =>
      profiles.edit({
        op: 'create',
        name,
        token: 'synthetic',
        route: { ANTHROPIC_BASE_URL: `https://${name}.invalid` }
      })
    const [first] = await create('first')
    const [, second] = await create('second')
    const terminal = await profiles.startTerminal(first.id, {}, {})
    const other = await profiles.startTerminal(first.id, {}, {})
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

it('rejects a queued desktop token rotation after a gateway change and a disconnect before save', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-approval-'))
  try {
    const file = join(home, 'private', 'profiles.json')
    const store = createOrcadSecretStore(() => {})
    await store.prepare({
      keyDir: home,
      machineIdentity: () => 'host',
      legacyKeyring: null,
      env: {}
    })
    const profiles = new ClaudeEnvProfiles(file, store, home)
    const [{ id }] = await profiles.edit({
      op: 'create',
      name: 'A',
      token: 'initial',
      route: { ANTHROPIC_BASE_URL: 'https://a.invalid' }
    })
    const rotation = { op: 'update', id, token: 'approved-for-a' }
    const arg = JSON.stringify(rotation)
    const approved = previewDesktopClaude(arg, profiles)
    const queued = profiles.edit(rotation, () => {
      if (previewDesktopClaude(arg, profiles).revision !== approved.revision) {
        throw new Error('Stale approval')
      }
    })
    const state = JSON.parse(readFileSync(file, 'utf8'))
    state.profiles[0].route.ANTHROPIC_BASE_URL = 'https://b.invalid'
    state.profiles[0].routeRevision++
    state.profiles[0].sealed = null
    writeFileSync(file, JSON.stringify(state))
    await expect(queued).rejects.toThrow('Stale approval')
    let connected = true
    const encrypt = store.encryptString.bind(store)
    store.encryptString = (value) => {
      connected = false
      return encrypt(value)
    }
    await expect(
      profiles.edit(rotation, () => {
        if (!connected) {
          throw new Error('Disconnected')
        }
      })
    ).rejects.toThrow('Disconnected')
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(state))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('pages a large profile without splitting Unicode or emitting oversized desktop frames', () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-pages-'))
  try {
    const file = join(home, 'profiles.json')
    const profiles = new ClaudeEnvProfiles(
      file,
      createOrcadSecretStore(() => {}),
      home
    )
    const id = '00000000-0000-4000-8000-000000000001'
    const binding = { executionHostId: id, claudeEnvProfileId: id, routeRevision: 1 }
    const bindings = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`chat:${i}${'🌐'.repeat(50)}`, binding])
    )
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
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
            credentialVersion: 0,
            sealed: null,
            route: { ANTHROPIC_BASE_URL: 'https://a.invalid' }
          }
        ]
      })
    )
    expect(() => listDesktopClaude('', profiles)).toThrow('too large')
    const { detail } = previewDesktopClaude(
      JSON.stringify({ op: 'delete', id, confirm: true }),
      profiles
    )
    expect(() => boundedDesktopResponse({ ticket: 'test', detail })).toThrow('too large')
    let request = JSON.stringify({ offset: 0 })
    let json = ''
    while (request) {
      const page = listDesktopClaude(request, profiles)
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
    expect(JSON.parse(json)).toEqual(profiles.list())
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
