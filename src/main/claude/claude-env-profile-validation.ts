import { createHash } from 'node:crypto'
import { z } from 'zod'
import { writeSecureFile } from '#shared/secure-storage/secure-file'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPrivateSetting } from '../claude-accounts/profiles/setup/claude-profile-private-settings'
import { apiKey, apiKeyEnv, route } from '#shared/self-hosted/claude-profile'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import { catalog, legacyCatalog, type Catalog, type Profile } from './claude-env-profile-schema'

const legacyFile = 'claude-env-profiles.json'

export class ClaudeProfileRouteError extends Error {}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw new Error('Cannot read Claude profile registry')
  }
}

export function readCatalog(file: string): Catalog | undefined {
  const current = readJson(file)
  const raw = current === undefined ? readJson(join(dirname(file), legacyFile)) : current
  if (raw === undefined) {
    return undefined
  }
  const decoded = current === undefined ? legacyCatalog.safeParse(raw) : catalog.safeParse(raw)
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

const EXTRA_ROUTE_ENV_KEYS = new Set([
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL'
])

export function clearClaudeRouteEnv(env: NodeJS.ProcessEnv): void {
  const routeKeys = new Set(Object.keys(route.shape).map((name) => name.toUpperCase()))
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase()
    if (isPrivateSetting(key) || EXTRA_ROUTE_ENV_KEYS.has(upper) || routeKeys.has(upper)) {
      delete env[key]
    }
  }
}

export function copyRoute(state: Catalog, id: string) {
  const result = route.safeParse(requireProfile(state, id).route)
  if (!result.success) {
    throw new ClaudeProfileRouteError('Create a new profile with a valid gateway and model names.')
  }
  return result.data
}

export function requireCliProfile(state: Catalog, id: string): Profile {
  const profile = requireProfile(state, id)
  if (profile.auth !== 'cli') {
    throw new ClaudeProfileRouteError(
      'Legacy Claude profile. Copy the route and confirm the new binding before use.'
    )
  }
  return profile
}

export function requireEnabledProfile(state: Catalog, id: string): Profile {
  const profile = requireCliProfile(state, id)
  if (!profile.enabled) {
    throw new ClaudeProfileRouteError('Claude profile disabled')
  }
  if (!profile.sealed) {
    throw new ClaudeProfileRouteError('Claude profile missing credentials')
  }
  return profile
}

export function readCredential(
  secrets: SecretStore,
  executionHostId: string,
  profile: Profile,
  sealed: string
) {
  try {
    const credential = z
      .object({
        id: z.string(),
        host: z.string(),
        version: z.number().int().positive(),
        base: z.string(),
        apiKeyEnv,
        apiKey
      })
      .parse(JSON.parse(secrets.decryptString(Buffer.from(sealed, 'base64'))))
    if (
      credential.id !== profile.id ||
      credential.host !== executionHostId ||
      credential.version !== profile.credentialVersion ||
      credential.base !== profile.route.ANTHROPIC_BASE_URL
    ) {
      throw new Error('mismatch')
    }
    return credential
  } catch {
    throw new Error('Claude profile credential unavailable')
  }
}

export function routeStamp(state: Catalog, id: string, revision: number) {
  const profile = requireEnabledProfile(state, id)
  if (profile.routeRevision !== revision) {
    throw new ClaudeProfileRouteError(
      'Claude route changed. Confirm the new route before resuming.'
    )
  }
  return { executionHostId: state.executionHostId, claudeEnvProfileId: id, routeRevision: revision }
}

function markerFile(file: string, key: string): string {
  return join(dirname(file), `${legacyFile}.routes`, createHash('sha256').update(key).digest('hex'))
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
