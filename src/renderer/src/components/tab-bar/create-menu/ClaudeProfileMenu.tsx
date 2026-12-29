import {
  getRuntimeEnvironmentRegistration,
  onRuntimeEnvironmentRevisionsPublished,
  type RuntimeEnvironmentRegistration
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  observedRuntimeEnvironmentRuntimeId,
  subscribeRuntimeCompatibilityStatus
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import { createWebRuntimeSessionTerminalResult } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-create-operation'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { listAgentMenuRows } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { agentMenuRowSupportsChat } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { readClaudeProfileChoices } from '@/runtime/native-chat/host-capabilities/claude-env-profiles'
import type { useTabAgentMenuLaunch } from '@/components/agent/launch-menu/use-tab-agent-menu-launch'

export function ClaudeProfileMenu({
  worktreeId,
  groupId,
  terminalOnly,
  model,
  launch
}: {
  worktreeId: string
  groupId: string
  terminalOnly: boolean
  model: NewTabAgentMenuModel
  launch: ReturnType<typeof useTabAgentMenuLaunch>
}) {
  const t = useTranslate()
  const row =
    model.state === 'settled'
      ? listAgentMenuRows(model.rows).find(
          (item) =>
            item.agent === 'claude' &&
            item.kind !== 'chat-unavailable' &&
            !(item.kind === 'chat' && item.setup)
        )
      : undefined
  const chat = !terminalOnly && row && agentMenuRowSupportsChat(row)
  const terminal =
    model.state === 'settled' &&
    !model.terminalPending &&
    (row?.kind === 'cli' ||
      row?.kind === 'terminal' ||
      model.detection.detectedIds?.includes('claude'))
  const host = chat || terminal ? row?.executionHostId : undefined
  const target = structuredAgentSessionTargetForHost(host)
  const environmentId = target?.kind === 'environment' ? target.environmentId : undefined
  const registration = useSyncExternalStore(onRuntimeEnvironmentRevisionsPublished, () =>
    environmentId ? getRuntimeEnvironmentRegistration(environmentId) : undefined
  )
  const runtimeId = useSyncExternalStore(subscribeRuntimeCompatibilityStatus, () =>
    environmentId ? observedRuntimeEnvironmentRuntimeId(environmentId) : undefined
  )
  const [choices, setChoices] = useState<
    NonNullable<Awaited<ReturnType<typeof readClaudeProfileChoices>>> & {
      host: string
      environmentId: string
      registration: RuntimeEnvironmentRegistration
    }
  >()
  useEffect(() => {
    setChoices(undefined)
    if (!host || !environmentId || !registration) {
      return
    }
    let active = true
    void readClaudeProfileChoices(
      { kind: 'environment', environmentId },
      registration.revision
    ).then((result) => {
      if (active && result && getRuntimeEnvironmentRegistration(environmentId) === registration) {
        setChoices({ host, environmentId, registration, ...result })
      }
    })
    return () => {
      active = false
    }
  }, [host, environmentId, registration, runtimeId])
  if (
    !host ||
    choices?.host !== host ||
    choices.environmentId !== environmentId ||
    choices.registration !== registration ||
    !choices.profiles.length
  ) {
    return null
  }
  const terminals =
    terminal && choices.runtimeId?.trim() && choices.runtimeId === runtimeId
      ? choices.profiles.filter((profile) => profile.revision !== undefined)
      : []
  if (!chat && !terminals.length) {
    return null
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {t('web.mygo.claudeProfile', 'Claude Profile')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {chat &&
          choices.profiles.map((profile) => (
            <DropdownMenuItem
              key={profile.id}
              onSelect={() => {
                launch(
                  { kind: 'chat', agent: 'claude', executionHostId: host },
                  undefined,
                  undefined,
                  profile.id
                )
              }}
            >
              <span className="max-w-64 truncate">{profile.name}</span>
            </DropdownMenuItem>
          ))}
        {terminals.map(
          ({ id, name, revision }) =>
            revision && (
              <DropdownMenuItem
                key={`terminal:${id}`}
                onSelect={() => {
                  void createWebRuntimeSessionTerminalResult({
                    environmentId: choices.environmentId,
                    worktreeId,
                    targetGroupId: groupId,
                    claudeProfile: {
                      id,
                      revision,
                      environmentId: choices.environmentId,
                      runtimeId: choices.runtimeId,
                      registration: choices.registration
                    }
                  })
                    .then(({ outcome }) => {
                      if (outcome.status === 'failed') {
                        setChoices((current) => (current === choices ? undefined : current))
                        toast.error(outcome.message)
                      }
                    })
                    .catch(() =>
                      toast.error(
                        t('web.mygo.claudeTerminalFailed', 'Could not start Claude terminal')
                      )
                    )
                }}
              >
                <span className="max-w-64 truncate">
                  {t('web.mygo.profileTerminal', 'Terminal · {{name}}', { name })}
                </span>
              </DropdownMenuItem>
            )
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
