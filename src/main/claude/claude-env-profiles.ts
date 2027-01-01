import * as activity from './claude-profile-activity'
import { ClaudeTerminalRoutes } from './claude-terminal-route'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getSecretStore, type SecretStore } from '#shared/secure-storage/secret-store'
import { writeSecureFile } from '#shared/secure-storage/secure-file'
import { edit, route } from '#shared/self-hosted/claude-profile'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import { orcadServedProfileId } from './orcad-served-profile'

import type { Catalog, Profile } from './claude-env-profile-schema'
import {
  applyClaudeCredential,
  saveClaudeCredential,
  type ClaudeProxyLaunch
} from './claude-env-profile-credential'
import {
  ClaudeProfileRouteError,
  bindChatRoute,
  saveCatalog,
  readCatalog,
  inheritChatRoute,
  requireProfile,
  requireCliProfile,
  requireEnabledProfile,
  clearClaudeRouteEnv,
  copyRoute,
  verifiedBinding,
  verifiedRoute,
  routeStamp
} from './claude-env-profile-validation'

const SETTINGS_OVERLAY_ENV_KEYS = new Set([
  ...Object.keys(route.shape),
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY'
])

export class ClaudeEnvProfiles {
  constructor(
    private readonly file: string,
    private readonly secrets: SecretStore,
    home = homedir()
  ) {
    this.terminals = new ClaudeTerminalRoutes(file, home)
  }

  readonly terminals: ClaudeTerminalRoutes

  choices(terminal = false) {
    return activity.profileChoices(this.file, terminal)
  }

  track(key: string, id: string, pid: number) {
    return activity.trackClaudeProcess(this.file, key, id, pid)
  }

  recovery(sessionIds: string[]) {
    return activity.recovery(this.file, sessionIds)
  }
  summaries() {
    return activity.profileSummaries(this.file)
  }

  async list() {
    return activity.withActivity(this.file, this.summaries())
  }

  approvalRevision() {
    return activity.approvalRevision(this.file)
  }

  async edit(input: unknown, revalidate?: () => void) {
    const summaries = await this.commitEdit(input, revalidate)
    return activity.withActivity(this.file, summaries)
  }

  async commitEdit(input: unknown, revalidate?: () => void, onChatBound?: (id: string) => void) {
    const request = edit.safeParse(input)
    if (!request.success) {
      throw new Error('Invalid Claude profile command')
    }
    const command = request.data
    return withFileTransactionLock(this.file, async () => {
      revalidate?.()
      const state: Catalog = readCatalog(this.file) ?? {
        version: 2,
        executionHostId: randomUUID(),
        profiles: [],
        defaultId: null,
        bindings: {}
      }
      if (command.op === 'bind') {
        const key = `${command.target}:${command.targetId}`
        const route = routeStamp(state, command.id, command.routeRevision)
        const previous = state.bindings[key]
        const terminalId = this.terminals.rebindOrigin(state, key, command.terminalId)
        state.bindings[key] = { ...route, terminalId, createdBy: previous?.createdBy }
      } else if (command.op === 'default') {
        if (command.id) {
          const target = requireProfile(state, command.id)
          routeStamp(state, command.id, command.routeRevision ?? target.routeRevision)
        }
        state.defaultId = command.id
      } else if (command.op === 'delete') {
        const removed = requireProfile(state, command.id)
        ;(state.previousRoutes ??= {})[`${removed.id}:${removed.routeRevision}`] = removed.route
        if (state.defaultId === command.id) {
          state.defaultId = null
        }
        state.profiles = state.profiles.filter((p) => p.id !== command.id)
      } else {
        let profile: Profile
        if (command.op === 'update') {
          profile = requireCliProfile(state, command.id)
          profile.name = command.name ?? profile.name
          profile.enabled = command.enabled ?? profile.enabled
          if (command.route && JSON.stringify(profile.route) !== JSON.stringify(command.route)) {
            const gatewayChanged =
              command.route.ANTHROPIC_BASE_URL !== profile.route.ANTHROPIC_BASE_URL
            if (gatewayChanged && !command.apiKey) {
              throw new Error('Specify a new API key for a different Claude gateway')
            }
            if (gatewayChanged) {
              profile.sealed = null
            }
            ;(state.previousRoutes ??= {})[`${profile.id}:${profile.routeRevision}`] = profile.route
            profile.route = command.route
            profile.routeRevision++
          }
        } else {
          profile = {
            id: randomUUID(),
            name: command.name,
            enabled: true,
            order: state.profiles.length,
            routeRevision: 1,
            auth: 'cli',
            route: command.op === 'copy' ? copyRoute(state, command.id) : command.route
          }
          state.profiles.push(profile)
        }
        if (command.op !== 'update' && !command.apiKey) {
          throw new Error('Claude profile requires an API key')
        }
        if (command.apiKey || command.apiKeyEnv || command.op !== 'update') {
          saveClaudeCredential(this.secrets, state, profile, command)
        }
      }
      if (command.op === 'update' && command.order !== undefined) {
        const moved = requireProfile(state, command.id)
        const sorted = state.profiles.filter((p) => p !== moved).sort((a, b) => a.order - b.order)
        sorted.splice(Math.max(0, command.order), 0, moved)
        sorted.forEach((p, index) => {
          p.order = index
        })
      }
      const binding = command.op === 'bind' ? `${command.target}:${command.targetId}` : undefined
      revalidate?.()
      saveCatalog(this.file, state, binding)
      if (command.op === 'bind' && command.target === 'chat') {
        onChatBound?.(command.targetId)
      }
      return this.summaries()
    })
  }

  async bindNewChat(sessionId: string, selectedId?: string, createdBy?: string): Promise<void> {
    const key = `chat:${sessionId}`
    const current = readCatalog(this.file)
    if (!selectedId && !current?.defaultId) {
      bindChatRoute(this.file, current, key, selectedId, createdBy)
      return
    }
    await withFileTransactionLock(this.file, async () => {
      bindChatRoute(this.file, readCatalog(this.file), key, selectedId, createdBy)
    })
  }

  async inheritChat(
    source: string,
    child: string,
    stamp: string | undefined,
    createdBy?: string
  ): Promise<void> {
    await withFileTransactionLock(this.file, async () => {
      inheritChatRoute(this.file, readCatalog(this.file), source, child, stamp, createdBy)
    })
  }

  automationRoute(automationId: string, sessionId?: string): string | undefined {
    const state = readCatalog(this.file)
    const expected = verifiedRoute(this.file, state, `automation:${automationId}`)
    if (!expected && state?.defaultId) {
      throw new ClaudeProfileRouteError('Select a Claude profile for this automation')
    }
    if (sessionId && verifiedRoute(this.file, state, `chat:${sessionId}`) !== expected) {
      throw new ClaudeProfileRouteError('Claude automation and chat routes differ')
    }
    return expected
  }

  async bindRun(
    automationId: string,
    runId: string,
    sessionId: string,
    fresh: boolean
  ): Promise<void> {
    const expected = this.automationRoute(automationId, fresh ? undefined : sessionId)
    if (!expected) {
      return
    }
    await withFileTransactionLock(this.file, async () => {
      const state = readCatalog(this.file)
      const key = `automation:${automationId}`
      const chat = `chat:${sessionId}`
      const run = `run:${runId}`
      const existing = verifiedRoute(this.file, state, chat)
      if (
        !state ||
        verifiedRoute(this.file, state, key) !== expected ||
        ((!fresh || existing) && existing !== expected) ||
        (state.bindings[run] && verifiedRoute(this.file, state, run) !== expected)
      ) {
        throw new Error('Claude automation route changed')
      }
      state.bindings[chat] ??= state.bindings[key]
      state.bindings[run] = state.bindings[key]
      saveCatalog(this.file, state, chat)
    })
  }

  async bindTerminalRun(automationId: string, runId: string, expected: string, previous?: string) {
    await withFileTransactionLock(this.file, async () => {
      const state = readCatalog(this.file)
      const key = `automation:${automationId}`
      const run = `run:${runId}`
      if (
        !state ||
        verifiedRoute(this.file, state, key) !== expected ||
        (previous && verifiedRoute(this.file, state, `run:${previous}`) !== expected) ||
        (state.bindings[run] && verifiedRoute(this.file, state, run) !== expected)
      ) {
        throw new Error('Claude automation and terminal routes differ')
      }
      state.bindings[run] = state.bindings[key]
      saveCatalog(this.file, state)
    })
  }

  checkTerminalRun(automationId: string, runId: string) {
    return this.terminals.checkRun(automationId, runId)
  }

  async startTerminal(
    source: string | { automationId: string; runId: string },
    env: NodeJS.ProcessEnv,
    launch: ClaudeProxyLaunch,
    expectedRevision?: number
  ) {
    return this.terminals.start((state) => {
      const id =
        typeof source === 'string'
          ? source
          : this.checkTerminalRun(source.automationId, source.runId)
      if (expectedRevision !== undefined) {
        routeStamp(state, id, expectedRevision)
      }
      this.resolveProfile(state, id, env, launch)
      return id
    })
  }

  checkLive(sessionId: string, stamp: string | undefined): void {
    if (verifiedRoute(this.file, readCatalog(this.file), `chat:${sessionId}`) !== stamp) {
      throw new Error('Restart Claude to use the authorized route')
    }
  }

  hasBinding(sessionId: string): boolean {
    return Boolean(verifiedBinding(this.file, readCatalog(this.file), `chat:${sessionId}`))
  }

  resolve(
    sessionId: string,
    env?: Record<string, string | undefined>,
    launch?: ClaudeProxyLaunch
  ): string | undefined {
    const state = readCatalog(this.file)
    const stamp = verifiedRoute(this.file, state, `chat:${sessionId}`)
    const ref = state?.bindings[`chat:${sessionId}`]
    const selected = ref?.claudeEnvProfileId
    if (!state || !selected) {
      return
    }
    this.resolveProfile(state, selected, env, launch)
    return stamp
  }

  private resolveProfile(
    state: Catalog,
    selected: string,
    env?: Record<string, string | undefined>,
    launch?: ClaudeProxyLaunch
  ): void {
    const profile = requireEnabledProfile(state, selected)
    if (!env) {
      return
    }
    // Never forward ambient credentials to another provider; only this profile's sealed key applies.
    clearClaudeRouteEnv(env)
    applyClaudeCredential(this.secrets, state, profile, env, launch)
  }

  overlayPath(key: string): string {
    const name = createHash('sha256').update(key).digest('hex')
    return join(dirname(this.file), 'claude-profile-overlays', `${name}.json`)
  }

  writeSettingsOverlay(
    key: string,
    env: Readonly<Record<string, string | undefined>>,
    base: Record<string, unknown> = {}
  ): string {
    const path = this.overlayPath(key)
    const overlayEnv: Record<string, string> = {}
    for (const [name, value] of Object.entries(env)) {
      if (value !== undefined && SETTINGS_OVERLAY_ENV_KEYS.has(name)) {
        overlayEnv[name] = value
      }
    }
    if (!overlayEnv.ANTHROPIC_BASE_URL) {
      throw new Error('Claude profile missing provider environment')
    }
    const priorEnv =
      base.env && typeof base.env === 'object' && !Array.isArray(base.env)
        ? (base.env as Record<string, unknown>)
        : {}
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    if (
      !writeSecureFile(path, JSON.stringify({ ...base, env: { ...priorEnv, ...overlayEnv } }), {
        ownerOnly: true,
        durable: true
      })
    ) {
      throw new Error('Cannot secure Claude profile settings overlay')
    }
    return path
  }

  removeOverlay(key: string): void {
    rmSync(this.overlayPath(key), { force: true })
  }
}

export function hostClaudeProfiles(): ClaudeEnvProfiles | undefined {
  const profileId = orcadServedProfileId()
  if (process.env.ORCA_SELF_HOSTED !== '1' || !profileId) {
    return undefined
  }
  return new ClaudeEnvProfiles(
    join(getOrcaProfileDirectory(profileId), 'claude-env-routes.json'),
    getSecretStore()
  )
}

export function clientClaudeProfileChoices() {
  const profiles = hostClaudeProfiles()
  return profiles
    ? {
        claudeEnvProfileSelection: 1 as const,
        claudeEnvProfiles: profiles.choices(true)
      }
    : {}
}
