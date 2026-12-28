import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { botHostMachineName } from '@/lib/bot-host-status'
import type { AppState } from '@/store/types'
import { BOT_ACCESS_COPY, botAccessPlace } from '../../../../../shared/bots/access/bot-access-copy'
import {
  toRuntimeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

type BotAccessPlaceWords = { computer: string; there: string; local: boolean }

/** The current host’s verified machine name, when available. */
function serverName(
  state: AppState,
  statuses: RuntimeStatuses,
  hostId: ExecutionHostId
): string | null {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    const environmentId = getPairedWebClientEnvironmentId(state)
    if (!environmentId) {
      return null
    }
    hostId = toRuntimeExecutionHostId(environmentId)
  }
  return botHostMachineName(hostId, state, statuses)
}

function placeFor(hostId: ExecutionHostId, name: string | null, t: Translate): BotAccessPlaceWords {
  // A paired web window's local host is its server, not the computer showing the page.
  const here = hostId === LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const place = botAccessPlace(here ? { kind: 'this-computer' } : { kind: 'unknown', name }, (id) =>
    t(`bots.access.${id}`, BOT_ACCESS_COPY[id])
  )
  return { ...place, local: here }
}

export function useBotAccessPlace(hostId: ExecutionHostId): BotAccessPlaceWords {
  const t = useTranslate()
  const name = useAppStoreWithHostStatuses((state, statuses) => serverName(state, statuses, hostId))
  return placeFor(hostId, name, t)
}
