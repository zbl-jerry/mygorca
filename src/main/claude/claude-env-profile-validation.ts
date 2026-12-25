import { createHash } from 'node:crypto'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { SecretStore } from '../../shared/secure-storage/secret-store'
import { PROXY_ENVIRONMENT_KEYS } from '../../shared/network/network-proxy'
import {
  catalog,
  proxy,
  token,
  route,
  type Catalog,
  type Profile
} from './claude-env-profile-schema'

export class ClaudeProfileRouteError extends Error {}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw new Error('Cannot read Claude profile or settings file')
  }
}

export function readCatalog(file: string): Catalog | undefined {
  const raw = readJson(file)
  if (raw === undefined) {
    return undefined
  }
  const decoded = catalog.safeParse(raw)
  if (!decoded.success) {
    throw new Error('Invalid Claude profile registry')
  }
  return decoded.data
}

export function requireProfile(state: Catalog, profileId: string): Profile {
  const profile = state.profiles.find((p) => p.id === profileId)
  if (!profile) {
    throw new ClaudeProfileRouteError('Claude profile removed or unknown')
  }
  return profile
}

export function checkSettings(home: string): void {
  const value = readJson(join(home, '.claude', 'settings.json'))
  if (value === undefined) {
    return
  }
  const parsed = z.object({ env: z.record(z.string(), z.unknown()).optional() }).safeParse(value)
  if (!parsed.success) {
    throw new Error('Invalid ~/.claude/settings.json')
  }
  const conflicts = Object.keys(parsed.data.env ?? {}).filter(
    (key) => managedKeys.has(key) || PROXY_ENVIRONMENT_KEYS.includes(key)
  )
  if (conflicts.length) {
    throw new Error(`Conflicting ~/.claude/settings.json env: ${conflicts.join(', ')}`)
  }
}
export const managedKeys = new Set([
  ...Object.keys(route.shape),
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_CUSTOM_HEADERS'
])

export function routeStamp(state: Catalog, id: string, revision: number) {
  const profile = requireProfile(state, id)
  if (!profile.enabled || !profile.sealed) {
    throw new ClaudeProfileRouteError('Claude profile disabled or missing credentials')
  }
  if (profile.routeRevision !== revision) {
    throw new ClaudeProfileRouteError(
      'Claude route changed. Confirm the new route before resuming.'
    )
  }
  return { executionHostId: state.executionHostId, claudeEnvProfileId: id, routeRevision: revision }
}

function markerFile(file: string, key: string): string {
  return join(`${file}.routes`, createHash('sha256').update(key).digest('hex'))
}

export function saveCatalog(file: string, state: Catalog, binding?: string): void {
  const options = { durable: true, ownerOnly: true }
  // Publish the independent guard first so an interrupted rebind cannot silently reuse the old route.
  if (
    binding &&
    !writeSecureFile(markerFile(file, binding), JSON.stringify(state.bindings[binding]), options)
  ) {
    throw new Error('Cannot secure Claude route marker')
  }
  if (!writeSecureFile(file, JSON.stringify(state), options)) {
    throw new Error('Cannot secure Claude profile registry')
  }
}

export function verifiedBinding(file: string, state: Catalog | undefined, key: string) {
  const ref = state?.bindings[key]
  if (!key.startsWith('run:')) {
    const marker = readJson(markerFile(file, key))
    if (marker !== undefined && JSON.stringify(marker) !== JSON.stringify(ref)) {
      throw new ClaudeProfileRouteError(
        'Claude binding missing or changed. Confirm the profile before resuming.'
      )
    }
  }
  if (!state || !ref) {
    return undefined
  }
  if (ref.executionHostId !== state.executionHostId) {
    throw new ClaudeProfileRouteError('Claude profile belongs to a different host')
  }
  return ref
}

export function verifiedRoute(
  file: string,
  state: Catalog | undefined,
  key: string
): string | undefined {
  const ref = verifiedBinding(file, state, key)
  return state && ref
    ? JSON.stringify(routeStamp(state, ref.claudeEnvProfileId, ref.routeRevision))
    : undefined
}

export function chatCreationKey(
  caller: string | undefined,
  operation: string,
  intent: unknown
): string {
  return createHash('sha256')
    .update(JSON.stringify([caller, operation, intent]))
    .digest('hex')
}

function checkCreation(
  state: Catalog | undefined,
  key: string,
  createdBy: string | undefined
): void {
  const prior = state?.bindings[key]?.createdBy
  if (prior && prior !== createdBy) {
    throw new Error('Claude chat binding belongs to another create operation')
  }
}

export function bindChatRoute(
  file: string,
  state: Catalog | undefined,
  key: string,
  selectedId?: string,
  createdBy?: string,
  terminalId?: string
): void {
  if (verifiedRoute(file, state, key)) {
    checkCreation(state, key, createdBy)
    if (selectedId && state?.bindings[key].claudeEnvProfileId !== selectedId) {
      throw new Error('Claude chat already bound to another profile')
    }
    return
  }
  const id = selectedId ?? state?.defaultId
  if (!id) {
    return
  }
  if (!state) {
    throw new Error('Unknown Claude profile')
  }
  const profile = requireProfile(state, id)
  state.bindings[key] = {
    ...routeStamp(state, profile.id, profile.routeRevision),
    terminalId,
    createdBy
  }
  saveCatalog(file, state, key)
}

export function inheritChatRoute(
  file: string,
  state: Catalog | undefined,
  source: string,
  child: string,
  stamp: string | undefined,
  createdBy?: string
): void {
  const targetKey = `chat:${child}`
  const current = verifiedRoute(file, state, targetKey)
  checkCreation(state, targetKey, createdBy)
  if (verifiedRoute(file, state, `chat:${source}`) !== stamp || (current && current !== stamp)) {
    throw new Error('Claude route changed while copying the conversation')
  }
  if (state && stamp && !current) {
    const { claudeEnvProfileId, routeRevision } = state.bindings[`chat:${source}`]
    state.bindings[targetKey] = {
      ...routeStamp(state, claudeEnvProfileId, routeRevision),
      createdBy
    }
    saveCatalog(file, state, targetKey)
  }
}

export function readCredential(
  secrets: SecretStore,
  executionHostId: string,
  profile: Profile,
  sealed: string
) {
  try {
    return z
      .object({
        id: z.literal(profile.id),
        host: z.literal(executionHostId),
        version: z.literal(profile.credentialVersion),
        base: z.literal(profile.route.ANTHROPIC_BASE_URL),
        token,
        proxy: proxy.optional()
      })
      .parse(JSON.parse(secrets.decryptString(Buffer.from(sealed, 'base64'))))
  } catch {
    throw new Error('Claude profile credential unavailable')
  }
}
