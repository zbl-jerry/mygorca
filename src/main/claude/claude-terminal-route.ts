import { agentSessionProviderHandleKey } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  pendingAgentSessionRewindFork,
  type AgentSessionRewindRecord
} from '../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { claudeSessionIdForOrcaSession } from './structured/lifecycle/claude-structured-session-id'
import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import type { Catalog } from './claude-env-profile-schema'
import {
  bindChatRoute,
  readCatalog,
  requireProfile,
  routeStamp,
  saveCatalog,
  verifiedRoute,
  verifiedBinding,
  ClaudeProfileRouteError,
  readJson
} from './claude-env-profile-validation'

// The transcript home is shared by all Orca profiles, including after a profile is removed.
function marker(home: string, id?: string) {
  const root = join(home, '.mygorca', 'claude-terminal-routes')
  return id ? join(root, createHash('sha256').update(id.trim().toLowerCase()).digest('hex')) : root
}

function markClaudeTerminal(home: string, id: string, stamp: string) {
  if (!writeSecureFile(marker(home, id), stamp, { durable: true, ownerOnly: true })) {
    throw new ClaudeProfileRouteError('Cannot secure Claude terminal route')
  }
}

function checkClaudeTerminalMarker(home: string, id: string, expected?: string) {
  if (JSON.stringify(readJson(marker(home, id))) !== expected) {
    throw new ClaudeProfileRouteError('Claude terminal profile missing or changed')
  }
}

export function refuseManagedClaudeResume(target?: string | null, home = homedir()) {
  const id = target?.match(
    /(?:^|[/\\])([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(?:\.jsonl)?$/i
  )?.[1]
  if (statSync(marker(home, id), { throwIfNoEntry: false })) {
    throw new ClaudeProfileRouteError('Resume the Claude conversation in a profile-bound chat')
  }
}

type AdoptionContext = {
  sessionId: string
  providerContextBoundary?: { operationId: string }
  providerHandleChain: readonly Pick<
    AgentSessionProviderHandleLink,
    'handle' | 'origin' | 'forkedFromKey'
  >[]
  rewind?: AgentSessionRewindRecord
}

function followsAdoption(record: AdoptionContext, terminalId: string, providerId: string) {
  const chain = record.providerHandleChain
  const clear = record.providerContextBoundary?.operationId
  const root = clear ? claudeSessionIdForOrcaSession(record.sessionId, clear) : terminalId
  if (!chain.length) {
    return !!clear && providerId === root
  }
  if (chain[0].handle.nativeId.toLowerCase() !== root) {
    return false
  }
  for (const [index, link] of chain.entries()) {
    if (link.handle.agent !== 'claude') {
      return false
    }
    const previous = chain[index - 1]?.handle
    if (
      previous &&
      previous.nativeId !== link.handle.nativeId &&
      (link.origin !== 'forked' || link.forkedFromKey !== agentSessionProviderHandleKey(previous))
    ) {
      return false
    }
  }
  const head = chain.at(-1)!.handle.nativeId
  const fork = pendingAgentSessionRewindFork(record.rewind, head)
  return providerId === (fork?.sessionId ?? head)
}

export class ClaudeTerminalRoutes {
  constructor(
    private readonly file: string,
    private readonly home: string
  ) {}

  checkRun(automationId: string, runId: string) {
    const state = readCatalog(this.file)
    const ref = state?.bindings[`run:${runId}`]
    if (
      !ref ||
      verifiedRoute(this.file, state, `automation:${automationId}`) !==
        verifiedRoute(this.file, state, `run:${runId}`)
    ) {
      throw new ClaudeProfileRouteError('Claude terminal route changed. Confirm the profile.')
    }
    return ref.claudeEnvProfileId
  }

  async start(resolve: (state: Catalog) => string) {
    return withFileTransactionLock(this.file, async () => {
      const state = readCatalog(this.file)
      if (!state) {
        throw new ClaudeProfileRouteError('Unknown Claude profile')
      }
      const id = resolve(state)
      const profile = requireProfile(state, id)
      const ref = routeStamp(state, id, profile.routeRevision)
      const providerId = randomUUID()
      const key = `terminal:${providerId}`
      state.bindings[key] = ref
      markClaudeTerminal(this.home, providerId, JSON.stringify(ref))
      saveCatalog(this.file, state, key)
      return providerId
    })
  }

  route(providerId: string) {
    const key = `terminal:${providerId.trim().toLowerCase()}`
    const stamp = verifiedRoute(this.file, readCatalog(this.file), key)
    checkClaudeTerminalMarker(this.home, providerId, stamp)
    return stamp
  }

  rebindOrigin(state: Catalog, key: string, requested?: string) {
    const prior = state.bindings[key]
    const id = requested?.toLowerCase() ?? prior?.terminalId
    if (id) {
      if (!key.startsWith('chat:') || !prior || (prior.terminalId && prior.terminalId !== id)) {
        throw new ClaudeProfileRouteError('Claude terminal session changed')
      }
      this.checkOrigin(state, id)
    }
    return id
  }

  private checkOrigin(state: Catalog, terminalId: string) {
    const origin = verifiedBinding(this.file, state, `terminal:${terminalId}`)
    if (!origin) {
      throw new ClaudeProfileRouteError('Claude terminal binding missing')
    }
    checkClaudeTerminalMarker(this.home, terminalId, JSON.stringify(origin))
  }

  checkAdoption(providerId: string, sessionId: string, record?: AdoptionContext | null) {
    const state = readCatalog(this.file)
    const key = `chat:${sessionId}`
    const terminalId = state?.bindings[key]?.terminalId
    if (state && terminalId) {
      if (terminalId !== providerId.trim().toLowerCase()) {
        if (record?.sessionId !== sessionId || !followsAdoption(record, terminalId, providerId)) {
          throw new ClaudeProfileRouteError('Claude terminal session changed')
        }
        refuseManagedClaudeResume(providerId, this.home)
      }
      // The terminal guard proves origin. Only this chat can authorize a new destination.
      this.checkOrigin(state, terminalId)
      verifiedRoute(this.file, state, key)
      return
    }
    const stamp = this.route(providerId)
    if (stamp && verifiedRoute(this.file, readCatalog(this.file), `chat:${sessionId}`) !== stamp) {
      throw new ClaudeProfileRouteError('Restart Claude to use the authorized route')
    }
  }

  async adopt(providerId: string, sessionId: string, stamp: string, createdBy: string) {
    await withFileTransactionLock(this.file, async () => {
      const state = readCatalog(this.file)
      const key = `terminal:${providerId.trim().toLowerCase()}`
      if (!state || this.route(providerId) !== stamp) {
        throw new ClaudeProfileRouteError('Claude terminal route changed')
      }
      bindChatRoute(
        this.file,
        state,
        `chat:${sessionId}`,
        state.bindings[key].claudeEnvProfileId,
        createdBy,
        providerId.trim().toLowerCase()
      )
    })
  }
}
