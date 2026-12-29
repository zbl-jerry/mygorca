import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'
import { translate } from '../../../i18n/mobile-i18n'
import {
  mobileClaudeProfileChoices,
  newTabSettingsRead
} from '../../../session/agent-launch/mobile-new-tab-settings-operations'
import type { MobileNewTabAgentOption } from '../../../session/agent-launch/mobile-new-tab-agent-options'
import { createMobileStructuredAgentSession } from '../../../session/native-chat/agent-session/mobile-structured-agent-session-launch'
import { launchedSelection, withLaunchReply } from '../../../session/tabs/pending-session-selection'

async function checkedClaudeProfile(
  client: RpcClient,
  worktreeId: string,
  id: string,
  isCurrent: () => boolean
) {
  const generation = client.getGeneration?.()
  const unavailable = () =>
    new Error(
      translate('chat.agentSession.launchFailed', 'Could not open {{agent}} chat.', {
        agent: 'Claude'
      })
    )
  const beforeSend = () => {
    if (
      !isCurrent() ||
      client.getGeneration?.() !== generation ||
      client.requestRoute?.({ worktree: `id:${worktreeId}` }).intermediary ||
      client.requestRoute?.(undefined).intermediary
    ) {
      throw unavailable()
    }
  }
  beforeSend()
  const response = await newTabSettingsRead.request(client, undefined, {
    failWhenDisconnected: true,
    beforeSend
  })
  const settings = newTabSettingsRead.interpret(response)()
  if (!mobileClaudeProfileChoices(settings).some((profile) => profile.id === id)) {
    throw unavailable()
  }
  beforeSend()
  return { claudeEnvProfileId: id, beforeSend }
}

export async function launchMobileNewTabChat(args: {
  client: RpcClient
  scope: Pick<MobileSessionTerminalCreateScope, 'route' | 'selection' | 'tabReconciliation'>
  agent: MobileNewTabAgentOption['agent'] | undefined
  profileId: string | undefined
  isCurrent: () => boolean
  clientMutationId: string
  reportCreateFailure: (message: string) => void
}): Promise<'accepted' | 'reported-failure' | undefined> {
  const { client, scope, agent, profileId, isCurrent, clientMutationId, reportCreateFailure } = args
  const { worktreeId } = scope.route
  const { pendingSelectionRef } = scope.selection
  const { fetchSessionTabs } = scope.tabReconciliation
  if (!agent || (profileId !== undefined && agent !== 'claude')) {
    reportCreateFailure('')
    return 'reported-failure'
  }
  pendingSelectionRef.current = launchedSelection(clientMutationId, {}, null)
  const profile =
    profileId === undefined
      ? undefined
      : await checkedClaudeProfile(client, worktreeId, profileId, isCurrent)
  const structured = await createMobileStructuredAgentSession(client, worktreeId, agent, profile)
  if (!isCurrent()) {
    return 'accepted'
  }
  if (structured.kind === 'created') {
    pendingSelectionRef.current = withLaunchReply(pendingSelectionRef.current, clientMutationId, {
      sessionId: structured.sessionId
    })
    void fetchSessionTabs()
    return 'accepted'
  }
  // Only an unprofiled launch can safely fall back to the CLI after refusal.
  if (profile || structured.kind === 'unknown') {
    reportCreateFailure(structured.kind === 'unsupported' ? '' : structured.message)
    return 'reported-failure'
  }
  return undefined
}
