import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  HostChatNamingUpdateSchema,
  applyHostChatNamingUpdate,
  hostChatNamingUpdateFromSourceControlAiPatch,
  projectHostChatNamingSettings,
  readHostChatNamingSettings,
  type HostChatNamingUpdate
} from '#shared/settings/host-chat-naming-settings'
import { hasMygo } from '@/web/mygo'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { normalizeWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { normalizeMachineName } from '#shared/remote-runtime/host-metadata/machine-name'

const MYGO_HOST_SYNCED_SETTING_KEYS = [
  'nestedWorkerMaxDepth',
  'orchestrationWorkerAutoReleaseEnabled',
  'orchestrationCoordinatorApprovalsEnabled',
  'codexTerminalServerIsolation',
  'experimentalShallowCloneRepack',
  'deleteChatHistoryWithWorkspace',
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace',
  'nativeChatAutoName',
  'nativeChatInlineVisuals',
  'agentDefaultSurface',
  'machineName'
] as const

function hostFields(
  settings: Partial<Pick<GlobalSettings, (typeof MYGO_HOST_SYNCED_SETTING_KEYS)[number]>>
): Partial<GlobalSettings> {
  return Object.fromEntries(
    MYGO_HOST_SYNCED_SETTING_KEYS.filter((key) => settings[key] !== undefined).map((key) => [
      key,
      settings[key]
    ])
  )
}

// The UI submits a complete Git AI configuration, not just the edited naming fields.
function namingDelta(
  previous: Partial<GlobalSettings>,
  config: NonNullable<GlobalSettings['sourceControlAi']>
): HostChatNamingUpdate {
  const current = projectHostChatNamingSettings(previous)
  const patch = hostChatNamingUpdateFromSourceControlAiPatch(current, config)
  if (!config.modelOverridesByOperation?.conversationName && current.modelChoice) {
    patch.modelChoice = null
  }
  for (const key of [
    'customAgentCommand',
    'modelChoice',
    'discoveredModelsByAgent',
    'discoveredModelsByAgentByHost',
    'discoveredAtByAgentByHost'
  ] as const) {
    if (structuralValuesEqual(patch[key] ?? null, current[key] ?? null)) {
      delete patch[key]
    }
  }
  return patch
}

type GitConfig = NonNullable<GlobalSettings['sourceControlAi']>

// Preserve local Git edits while a naming write is pending, but never stage its host-owned fields.
function withConfirmedNaming(local: GitConfig, confirmed: GlobalSettings): GitConfig {
  const saved = normalizeSourceControlAiSettings(
    confirmed.sourceControlAi,
    confirmed.commitMessageAi
  )
  return {
    ...local,
    customAgentCommand: saved.customAgentCommand,
    actions: { ...local.actions, conversationName: saved.actions?.conversationName },
    modelOverridesByOperation: {
      ...local.modelOverridesByOperation,
      conversationName: saved.modelOverridesByOperation?.conversationName
    },
    discoveredModelsByAgent: saved.discoveredModelsByAgent,
    discoveredModelsByAgentByHost: saved.discoveredModelsByAgentByHost,
    discoveredAtByAgentByHost: saved.discoveredAtByAgentByHost
  }
}

// An unrelated write can fence publication of a successful save to the renderer store.
export function rebaseMygoNaming(rendered: GlobalSettings, edited: GitConfig): GitConfig {
  const confirmed = window.api.settings.getSync()
  if (!confirmed || structuralValuesEqual(confirmed.sourceControlAi, rendered.sourceControlAi)) {
    return edited
  }
  return applyHostChatNamingUpdate(
    { sourceControlAi: withConfirmedNaming(edited, confirmed) },
    namingDelta(rendered, edited)
  )
}

export function takeMygoHostUpdates(
  localUpdates: Partial<GlobalSettings>,
  previous: GlobalSettings,
  connected: boolean
): Record<string, unknown> {
  if (!hasMygo()) {
    return {}
  }
  if (localUpdates.workspaceCleanupPolicy !== undefined) {
    throw new Error('Use workspaceCleanup.applyRules with the confirmed cleanup rules.')
  }
  if (localUpdates.machineName !== undefined) {
    localUpdates.machineName = normalizeMachineName(localUpdates.machineName)
  }
  const updates: Record<string, unknown> = hostFields(localUpdates)
  for (const key of MYGO_HOST_SYNCED_SETTING_KEYS) {
    delete localUpdates[key]
  }
  if (localUpdates.sourceControlAi) {
    const delta = namingDelta(previous, localUpdates.sourceControlAi)
    if (Object.keys(delta).length) {
      updates.chatNaming = delta
      // An unacknowledged recipe must not become the diff base for the retry.
      localUpdates.sourceControlAi = withConfirmedNaming(localUpdates.sourceControlAi, previous)
    }
  }
  if (!connected && Object.keys(updates).length) {
    throw new Error('The paired host is unavailable.')
  }
  return updates
}

export function readMygoHostSettings(
  local: Partial<GlobalSettings>,
  reply: HostSettingsReply
): Partial<GlobalSettings> {
  const next = hostFields(reply)
  if (reply.workspaceCleanupPolicy !== undefined) {
    next.workspaceCleanupPolicy = normalizeWorkspaceCleanupRules(reply.workspaceCleanupPolicy)
  }
  const naming = readHostChatNamingSettings(reply)
  if (naming) {
    next.sourceControlAi = applyHostChatNamingUpdate(local, {
      ...naming,
      recipe: { agentId: null, agentArgs: '', ...naming.recipe },
      modelChoice: naming.modelChoice ?? null
    })
  }
  return next
}

function confirmsNaming(
  actual: ReturnType<typeof projectHostChatNamingSettings>,
  expected: ReturnType<typeof projectHostChatNamingSettings>,
  requested: HostChatNamingUpdate
): boolean {
  const actualRecipe = { agentId: null, agentArgs: '', ...actual.recipe }
  const expectedRecipe = { agentId: null, agentArgs: '', ...expected.recipe }
  if (
    requested.recipe &&
    !Object.keys(requested.recipe).every((key) =>
      structuralValuesEqual(
        Reflect.get(actualRecipe, key) ?? null,
        Reflect.get(expectedRecipe, key) ?? null
      )
    )
  ) {
    return false
  }
  for (const key of [
    'modelChoice',
    'customAgentCommand',
    'discoveredModelsByAgent',
    'discoveredModelsByAgentByHost',
    'discoveredAtByAgentByHost'
  ] as const) {
    if (
      Object.hasOwn(requested, key) &&
      !structuralValuesEqual(actual[key] ?? null, expected[key] ?? null)
    ) {
      return false
    }
  }
  return true
}

export function runtimeSettingsWriteReply(
  reply: HostSettingsReply,
  sent: Record<string, unknown>,
  latest: () => GlobalSettings,
  sameEnvironment: boolean
): Partial<GlobalSettings> {
  if (!sameEnvironment) {
    throw new Error('The paired host changed while saving settings.')
  }
  // Never merge the host's abbreviated launch recipes or unrequested host preferences.
  const acknowledged = Object.fromEntries(
    Object.entries(reply).filter(([key]) => key !== 'chatNaming' && Object.hasOwn(sent, key))
  )
  const next = hostFields(acknowledged)
  for (const key of MYGO_HOST_SYNCED_SETTING_KEYS) {
    if (sent[key] !== undefined && sent[key] !== next[key]) {
      throw new Error(`The host did not confirm ${key}.`)
    }
  }
  if (sent.chatNaming) {
    const naming = readHostChatNamingSettings(reply)
    const parsedRequested = HostChatNamingUpdateSchema.safeParse(sent.chatNaming)
    if (!parsedRequested.success) {
      throw new Error('The host did not confirm chat naming settings.')
    }
    const requested = parsedRequested.data
    const expected = projectHostChatNamingSettings({
      sourceControlAi: applyHostChatNamingUpdate(latest(), requested)
    })
    if (!naming || !confirmsNaming(naming, expected, requested)) {
      throw new Error('The host did not confirm chat naming settings.')
    }
    next.sourceControlAi = readMygoHostSettings(latest(), reply).sourceControlAi
  }
  return next
}
