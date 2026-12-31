import { isMygoRelaySettingsTarget } from '@/runtime/hosts/selection/settings-host-scope'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '../../../../../../shared/agent-launch/choices/agent-launch-settings'
import {
  type AgentCatalogSlots,
  type AgentPermissionsRenderer,
  AgentLaunchSettingsCatalog
} from './AgentLaunchSettingsCatalog'
import { AgentLaunchSettingsLoading } from './AgentLaunchSettingsLoading'

import {
  mutateHostAgentLaunchSettings,
  readHostAgentLaunchSettings,
  hostSupportsAutoPermissions,
  hostSupportsLaunchChoices,
  hostSupportsNativeChatPermissions,
  hostSupportsOwnChatPermissions,
  type AgentLaunchSettingsOwner
} from '../../../../runtime/agent-launch-settings/agent-launch-settings-transport'
import { Button } from '../../../ui/button'
import {
  useAgentPermissionOverrideNotice,
  type SelectPermissionOverrides
} from '../permissions/agent-permission-override-notice'
import { useTranslate } from '@/i18n/use-translate'

type ReadState =
  | { kind: 'loading' | 'unsupported' | 'failed' }
  | {
      kind: 'ready'
      owner: AgentLaunchSettingsOwner
      settings: AgentLaunchSettings
      autoSupported: boolean
      choicesSupported: boolean
      nativeChatPermissionsSupported: boolean
      chatOwnSupported: boolean
    }

export function HostAgentLaunchSettings({
  environmentId,
  pairingRevision,
  hostName,
  renderPermissions,
  catalogSlots
}: AgentLaunchSettingsOwner & {
  hostName: string
  renderPermissions: AgentPermissionsRenderer
  catalogSlots?: AgentCatalogSlots
}): React.JSX.Element {
  const t = useTranslate()
  const readOnly = isMygoRelaySettingsTarget({ kind: 'environment', environmentId })
  const owner = useMemo(
    () => ({ environmentId, pairingRevision }),
    [environmentId, pairingRevision]
  )
  const detectionTarget = useMemo(
    () => ({ kind: 'runtime' as const, environmentId }),
    [environmentId]
  )
  const notify = useAgentPermissionOverrideNotice()
  const controllerRef = useRef<AbortController | null>(null)
  const currentRead = useRef<ReadState>({ kind: 'loading' })
  const [read, publishRead] = useState(currentRead.current)
  const setRead = useCallback((next: ReadState): void => {
    currentRead.current = next
    publishRead(next)
  }, [])
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const mutationTail = useRef<Promise<void> | null>(null)
  const refresh = useCallback(async (): Promise<boolean> => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const retainCatalog =
      currentRead.current.kind === 'ready' && currentRead.current.owner === owner
    setRefreshing(true)
    setRefreshFailed(false)
    if (!retainCatalog) {
      setRead({ kind: 'loading' })
    }
    let refreshed = false
    try {
      const [
        settings,
        autoSupported,
        nativeChatPermissionsSupported,
        chatOwnSupported,
        choicesSupported
      ] = await Promise.all([
        readHostAgentLaunchSettings(owner, controller.signal),
        hostSupportsAutoPermissions(owner),
        hostSupportsNativeChatPermissions(owner),
        hostSupportsOwnChatPermissions(owner),
        hostSupportsLaunchChoices(owner)
      ])
      if (!controller.signal.aborted) {
        setRead(
          settings
            ? {
                kind: 'ready',
                owner,
                settings,
                autoSupported,
                choicesSupported,
                nativeChatPermissionsSupported,
                chatOwnSupported
              }
            : { kind: 'unsupported' }
        )
        refreshed = Boolean(settings)
      }
    } catch {
      if (!controller.signal.aborted) {
        if (retainCatalog) {
          setRefreshFailed(true)
        } else {
          setRead({ kind: 'failed' })
        }
      }
    }
    if (!controller.signal.aborted) {
      setRefreshing(false)
    }
    return refreshed
  }, [owner, setRead])
  useLayoutEffect(() => {
    void refresh()
    return () => controllerRef.current?.abort()
  }, [refresh])
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const write = (mutationTail.current ?? Promise.resolve()).catch(() => {}).then(operation)
    mutationTail.current = write
    return write
  }
  const refreshAfterWrites = (detect: () => void): void => {
    const controller = controllerRef.current
    if (readOnly || !controller) {
      return
    }
    // A click can blur an editor and queue its save on this same controller.
    void enqueue(async () => {
      const latest = currentRead.current
      if (controller.signal.aborted || latest.kind !== 'ready' || latest.owner !== owner) {
        return
      }
      if (await refresh()) {
        detect()
      }
    })
  }
  const write = async (
    mutation: AgentLaunchSettingsMutation,
    acknowledged?: (before: AgentLaunchSettings, after: AgentLaunchSettings) => void
  ): Promise<void> => {
    const controller = controllerRef.current
    const latest = currentRead.current
    if (
      readOnly ||
      !controller ||
      controller.signal.aborted ||
      latest.kind !== 'ready' ||
      latest.owner !== owner
    ) {
      throw new Error('agent_launch_settings_unavailable')
    }
    setSaveFailed(false)
    try {
      const settings = await mutateHostAgentLaunchSettings(owner, mutation, controller.signal)
      controller.signal.throwIfAborted()
      setRead({ ...latest, settings })
      acknowledged?.(latest.settings, settings)
    } catch {
      if (!controller.signal.aborted) {
        setSaveFailed(true)
      }
      throw new Error('agent_launch_settings_save_failed')
    }
  }
  const permissions = () => {
    const latest = currentRead.current
    return latest.kind === 'ready' ? latest.settings.agentPermission : undefined
  }
  const follow = (select: SelectPermissionOverrides) =>
    enqueue(async () => {
      for (const agent of select(permissions())) {
        if (select(permissions()).includes(agent)) {
          await write({ type: 'permission', agent, choice: 'default' })
        }
      }
    })
  const mutate = (mutation: AgentLaunchSettingsMutation): Promise<void> =>
    enqueue(() =>
      write(mutation, (before, after) =>
        notify(before.agentPermission, after.agentPermission, mutation, follow)
      )
    )
  if (read.kind === 'loading' || (read.kind === 'ready' && read.owner !== owner)) {
    return <AgentLaunchSettingsLoading />
  }
  if (read.kind !== 'ready') {
    return (
      <div
        data-agent-settings-state={read.kind}
        className="space-y-2 text-sm text-muted-foreground"
      >
        <p>
          {read.kind === 'unsupported'
            ? t(
                'settings.agents.updateHost',
                'Update this server to edit its agent launch settings.'
              )
            : t(
                'settings.agents.readFailed',
                'Couldn’t read agent settings. Check the host connection and try again.'
              )}
        </p>
        {read.kind === 'failed' ? (
          <Button type="button" variant="ghost" size="xs" onClick={() => void refresh()}>
            {t('auto.components.settings.AgentsPane.retryDetection', 'Retry')}
          </Button>
        ) : null}
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {refreshFailed && (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'settings.agents.readFailed',
            'Couldn’t read agent settings. Check the host connection and try again.'
          )}
        </p>
      )}
      <fieldset
        disabled={readOnly || refreshing}
        inert={readOnly || refreshing}
        className="min-w-0 space-y-10"
      >
        <AgentLaunchSettingsCatalog
          settings={read.settings}
          mutate={mutate}
          detectionTarget={detectionTarget}
          hostName={hostName}
          renderPermissions={renderPermissions}
          autoSupported={read.autoSupported}
          choicesSupported={read.choicesSupported}
          nativeChatPermissionsSupported={read.nativeChatPermissionsSupported}
          chatOwnSupported={read.chatOwnSupported}
          catalogSlots={catalogSlots}
          refreshingHost={refreshing}
          refreshHost={readOnly ? undefined : refreshAfterWrites}
        />
      </fieldset>
      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'settings.agents.saveFailed',
            'Couldn’t save agent settings. Check the host connection and try again.'
          )}
        </p>
      ) : null}
    </div>
  )
}
