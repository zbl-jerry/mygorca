import { isBunCompiledExecutable } from '../../shared/runtime/bun-compiled-executable'
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import {
  readCatalog,
  verifiedRoute,
  ClaudeProfileRouteError,
  readJson
} from './claude-env-profile-validation'

const activity = lazyZodSchema(() =>
  z.object({ pid: z.number().int().positive(), key: z.string(), id: z.uuid() })
)

// The interactive CLI runs in another process. These leases are display-only, never route authority.
export function trackClaudeProcess(file: string, key: string, id: string, pid: number) {
  const path = join(`${file}.active`, randomUUID())
  writeSecureFile(path, JSON.stringify({ key, id, pid }), { ownerOnly: true })
  return () => {
    try {
      rmSync(path, { force: true })
    } catch {
      /* A stale lease is checked against its PID. */
    }
  }
}
function runningClaudeProcesses(file: string) {
  const root = `${file}.active`
  const running = new Map<string, string[]>()
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return running
  }
  for (const entry of entries) {
    try {
      const { pid, key, id } = activity.parse(readJson(join(root, entry)))
      process.kill(pid, 0)
      const keys = running.get(id) ?? []
      keys.push(key)
      running.set(id, keys)
    } catch {
      continue
    }
  }
  return running
}
export function recovery(file: string, sessionIds: string[]) {
  const state = readCatalog(file)
  if (!state) {
    return []
  }
  return sessionIds.flatMap((sessionId) => {
    const key = `chat:${sessionId}`
    const ref = state.bindings[key]
    if (!ref) {
      return []
    }
    try {
      verifiedRoute(file, state, key)
      return []
    } catch (error) {
      if (!(error instanceof ClaudeProfileRouteError)) {
        throw error
      }
      const { claudeEnvProfileId: id, routeRevision } = ref
      const current = state.profiles.find((p) => p.id === id)
      return [
        {
          sessionId,
          id,
          routeRevision,
          reason: error.message,
          route:
            current?.routeRevision === routeRevision
              ? current.route
              : state.previousRoutes?.[`${id}:${routeRevision}`]
        }
      ]
    }
  })
}

export function listProfiles(file: string) {
  const state = readCatalog(file)
  if (!state) {
    return []
  }
  const live = runningClaudeProcesses(file)
  return state.profiles
    .sort((a, b) => a.order - b.order)
    .map(({ id, name, enabled, order, routeRevision, route, auth }) => ({
      id,
      name,
      enabled,
      order,
      routeRevision,
      route,
      configured: auth === 'cli',
      isDefault: state.defaultId === id,
      running: live.get(id) ?? [],
      references: Object.keys(state.bindings).filter(
        (key) => state.bindings[key].claudeEnvProfileId === id
      )
    }))
}

export function approvalRevision(file: string) {
  return createHash('sha256')
    .update(JSON.stringify(readCatalog(file) ?? null))
    .digest('hex')
}

export function profileChoices(file: string, includeTerminal: boolean) {
  const terminal = includeTerminal && process.platform !== 'win32' && isBunCompiledExecutable()
  return (readCatalog(file)?.profiles ?? [])
    .map(({ id, name, enabled, auth, order, routeRevision }) => ({
      ...(terminal ? { revision: routeRevision } : {}),
      id,
      name,
      enabled: enabled && auth === 'cli',
      order
    }))
    .sort((a, b) => a.order - b.order)
}
