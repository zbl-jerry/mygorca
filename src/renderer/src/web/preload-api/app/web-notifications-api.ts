import { getMygoLocalEnvironmentId } from '@/runtime/hosts/mygo-local-host'
import { getActiveWebEnvironmentOrNull } from '../../runtime/client/web-active-environment-ref'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { hasMygo, invokeMygo } from '../mygo'
import type { PreloadApi } from '../../../../../preload/api-types'
import { structuredPromptWasSettled } from '../../../../../shared/agent-session/view/agent-session-attention'
import {
  notificationWasAcknowledged,
  NotificationAttentionReadFrontiers
} from '../../../../../shared/notifications/notification-attention-acknowledgement'
import {
  getEffectiveNotificationSoundId,
  type NotificationDispatchRequest,
  type NotificationDismissResult
} from '../../../../../shared/notifications/notification-settings-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getBrowserPlatform, readJson, SETTINGS_STORAGE_KEY } from '../web-storage'

function notificationSettings() {
  return {
    ...getDefaultNotificationSettings(),
    ...readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {}).notifications
  }
}

type Banner = Pick<
  NotificationDispatchRequest,
  'worktreeId' | 'workspaceExecutionHostId' | 'executionHost' | 'paneKey' | 'viewedPrompt'
> & { origin: NotificationDispatchRequest['structuredOrigin'] }

export function createNotificationsApi(): NonNullable<Partial<PreloadApi>['notifications']> {
  const banners = new Map<string, Banner>()
  const frontiers = new NotificationAttentionReadFrontiers()
  const retire = async (op: string, matches: (banner: Banner, id: string) => boolean) => {
    const entries = [...banners].filter(([id, banner]) => matches(banner, id))
    if (!entries.length) {
      return { dismissed: 0 }
    }
    const result = await invokeMygo<NotificationDismissResult>(
      op,
      JSON.stringify(entries.map(([id]) => id))
    )
    for (const [id, banner] of entries) {
      if (banners.get(id) === banner) {
        banners.delete(id)
      }
    }
    return result
  }
  return {
    getDesktopAwayState: async () => undefined,
    dispatch: async (args) => {
      if (!hasMygo()) {
        return { delivered: false, reason: 'not-supported' }
      }
      const {
        worktreeId,
        workspaceExecutionHostId,
        executionHost,
        paneKey,
        viewedPrompt,
        structuredOrigin: origin
      } = args
      const banner = {
        worktreeId,
        workspaceExecutionHostId,
        executionHost,
        paneKey,
        viewedPrompt,
        origin
      }
      if (frontiers.covers(banner)) {
        return { delivered: false, reason: 'already-read' }
      }
      const settings = notificationSettings()
      const source = args.notificationSourceId
      const muted = settings.mutedNotificationSourceIds
      if (source && Array.isArray(muted) && muted.length) {
        const active = getActiveWebEnvironmentOrNull()
        const localId = active && getMygoLocalEnvironmentId([active])
        const runtime = localId && toRuntimeExecutionHostId(localId)
        const alias =
          source === LOCAL_EXECUTION_HOST_ID
            ? runtime
            : source === runtime
              ? LOCAL_EXECUTION_HOST_ID
              : null
        if (muted.includes(source) || (alias && muted.includes(alias))) {
          return { delivered: false, reason: 'host-muted' }
        }
      }
      const id = args.notificationId || createNonSecureContextUuid()
      if (!banners.has(id) && banners.size >= 256) {
        const oldest = banners.keys().next().value
        await retire('notify.dismiss', (_, key) => key === oldest)
      }
      const silent = getEffectiveNotificationSoundId(settings) !== 'system'
      banners.set(id, banner)
      try {
        await invokeMygo(
          'notify',
          JSON.stringify({
            id,
            body: args.worktreeLabel ?? args.terminalTitle ?? 'Workspace activity',
            silent
          })
        )
        return { delivered: true }
      } catch (error) {
        if (banners.get(id) === banner) {
          banners.delete(id)
        }
        throw error
      }
    },
    acknowledgeAttention: (ack, host) => {
      frontiers.accept(ack, host)
      return retire(
        'notify.ack',
        (banner) => !banner.viewedPrompt && notificationWasAcknowledged(banner, ack, host)
      )
    },
    dismiss: (ids, paneKeys = [], reads = []) => {
      for (const read of reads) {
        frontiers.accept({ reads: [read] }, read.executionHost)
      }
      return retire('notify.dismiss', (banner, id) =>
        banner.origin
          ? reads.some(
              (read) =>
                (!banner.viewedPrompt || read.intent === 'explicit') &&
                notificationWasAcknowledged(banner, { reads: [read] }, read.executionHost)
            )
          : ids.includes(id) || (!!banner.paneKey && paneKeys.includes(banner.paneKey))
      )
    },
    settleStructuredPrompts: async (scope, sessionId, executionHost, journalCursor) => {
      await retire('notify.dismiss', (banner) =>
        structuredPromptWasSettled(banner.origin, banner.executionHost, {
          scope,
          sessionId,
          executionHost,
          journalCursor,
          pendingPromptIds: []
        })
      )
    },
    structuredChatClosed: async (paneKey) => {
      await retire(
        'notify.dismiss',
        (banner) => banner.viewedPrompt === true && banner.paneKey === paneKey
      )
    },
    openSystemSettings: () => (hasMygo() ? invokeMygo('notify.settings') : Promise.resolve()),
    getPermissionStatus: () =>
      Promise.resolve({ supported: hasMygo(), platform: getBrowserPlatform(), requested: false }),
    probeDelivery: () => Promise.resolve({ state: 'unsupported' as const, authoritative: false }),
    playSound: (options) => {
      if (!hasMygo()) {
        return Promise.resolve({ played: false })
      }
      const settings = notificationSettings()
      return invokeMygo(
        'notify.sound',
        JSON.stringify({
          id: getEffectiveNotificationSoundId(settings),
          path: settings.customSoundPath,
          volume: options?.volume ?? settings.customSoundVolume,
          force: options?.force
        })
      )
    },
    // MyGo has no main-process owner notices; the dispatch caller plays the chosen sound.
    onPlayRequested: () => () => {}
  }
}
