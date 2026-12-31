import { CLAUDE_MODEL_LIST_STDIN } from '#shared/agent-session/options/model-catalog/claude-model-list-probe'
import { isSelfHostedBuild } from '#shared/self-hosted/feature-policy'
import type { AgentSessionAccountKind } from '#shared/agent-session/failures/agent-session-availability'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import {
  isCompleteClaudeModelListing,
  listedModels
} from '../structured/launch/claude-structured-model-catalog'
import { claudeCatalogSignedOut } from './claude-model-catalog-signed-out'
import {
  claudeFastModeSupport,
  wireClaudeModels
} from '../structured/launch/claude-structured-catalog-listing'
import { readClaudeSettingsApplied } from '../structured/launch/claude-structured-session-options'
import { asPlainRecord } from '#shared/validation/plain-record'

export function claudeCatalogRequests(selfHosted: boolean) {
  const requests = ['orca-model-discovery']
  let stdin = CLAUDE_MODEL_LIST_STDIN
  if (!selfHosted) {
    for (const [request_id, subtype] of [
      ['orca-model-settings', 'get_settings'],
      ['orca-signin-discovery', 'initialize']
    ]) {
      requests.push(request_id)
      stdin += `${JSON.stringify({ type: 'control_request', request_id, request: { subtype } })}\n`
    }
  }
  return { requests, stdin }
}

export function readClaudeCatalogObservation(
  replies: ReadonlyMap<string, unknown>,
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  ultracodeAtAnyLevel = false
): AgentModelCatalogSuccess {
  const listing = replies.get('orca-model-discovery') ?? replies.get('orca-signin-discovery')
  const models = listedModels(listing)
  if (models.length === 0) {
    throw new Error('claude listed no models')
  }
  const fastModeSupport = claudeFastModeSupport(models)
  const result = {
    models: wireClaudeModels(models),
    origin: 'probe' as const,
    complete: isCompleteClaudeModelListing(listing),
    ...(fastModeSupport ? { fastModeSupport } : {})
  }
  if (isSelfHostedBuild()) {
    return { ...result, accountKnown: false, canPersistVerification: false }
  }
  const settings = replies.get('orca-model-settings')
  const applied = asPlainRecord(asPlainRecord(settings)?.applied)
  const configured =
    applied &&
    ['model', 'effort'].every((key) => applied[key] == null || typeof applied[key] === 'string')
      ? (readClaudeSettingsApplied(settings) ?? undefined)
      : undefined
  const usesKeychain =
    process.platform === 'darwin' && !CLAUDE_AUTH_ENV_VARS.some((key) => env[key])
  const accountKnown =
    asPlainRecord(asPlainRecord(replies.get('orca-signin-discovery'))?.account) !== null &&
    asPlainRecord(asPlainRecord(settings)?.effective) !== null
  return {
    models: wireClaudeModels(models, ultracodeAtAnyLevel),
    origin: 'probe',
    complete: isCompleteClaudeModelListing(listing) && configured !== undefined && accountKnown,
    accountKnown,
    ...(usesKeychain ? { canPersistVerification: false } : {}),
    ...(configured ? { configured } : {}),
    ...(claudeCatalogSignedOut(replies.get('orca-signin-discovery'), settings, env)
      ? { unavailable: { reason: 'notSignedIn', account } }
      : {})
  }
}
