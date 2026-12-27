import { useMemo } from 'react'
import { isRuntimeHostPairingRefused } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { restingRemoteServerVersion } from '../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '@/web/preload-api/mygo'
import type { AppState } from '@/store/types'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'

type Entries = Map<string, RemoteServerUpdateEntry>

declare const MYGORCA_UPSTREAM_VERSION: string

// What a server can no longer back once it refuses this pairing: an offer, a retry, "up to date".
const WITHDRAWN: ReadonlySet<string> = new Set(['available', 'failed', 'current', 'updated'])

function usesUpstreamBaseline(entry: RemoteServerUpdateEntry): boolean {
  return (
    (entry.phase === 'current' || entry.phase === 'manual') &&
    entry.support?.manualOnly === true &&
    selfHosted &&
    hasMygo() &&
    typeof MYGORCA_UPSTREAM_VERSION === 'string'
  )
}

/** One id per line: servers still showing such a state that now refuse this pairing. */
export function refusedRemoteServerUpdateIds(entries: Entries, statuses: RuntimeStatuses): string {
  let ids = ''
  for (const entry of entries.values()) {
    if (
      (WITHDRAWN.has(entry.phase) || usesUpstreamBaseline(entry)) &&
      isRuntimeHostPairingRefused(statuses.get(entry.environmentId))
    ) {
      ids += `${entry.environmentId}\n`
    }
  }
  return ids
}

/** Those servers as the next check would leave them: unreachable, with nothing to update or retry. */
export function withoutRefusedRemoteServerUpdates(entries: Entries, refusedIds: string): Entries {
  if (!refusedIds) {
    return entries
  }
  const next = new Map(entries)
  for (const id of refusedIds.split('\n')) {
    const entry = entries.get(id)
    if (entry) {
      next.set(id, { ...entry, phase: 'offline', targetVersion: null, error: null })
    }
  }
  return next
}

const selectRefusedIds = (state: AppState, statuses: RuntimeStatuses): string =>
  refusedRemoteServerUpdateIds(state.remoteServerUpdates, statuses)

/** The update entries every surface shows, so a revoked or replaced server offers no action on any. */
export function useRemoteServerUpdates(): Entries {
  const entries = useAppStoreKey('remoteServerUpdates')
  const refusedIds = useAppStoreWithHostStatuses(selectRefusedIds)
  return useMemo(() => {
    const visible = withoutRefusedRemoteServerUpdates(entries, refusedIds)
    let rows = visible
    for (const [id, entry] of visible) {
      if (!usesUpstreamBaseline(entry)) {
        continue
      }
      // Only the display phase uses bundled Orca; keep the coordinator's update target.
      const clientVersion = MYGORCA_UPSTREAM_VERSION
      const { phase } = restingRemoteServerVersion({
        currentVersion: entry.currentVersion,
        clientVersion
      })
      if (rows === visible) {
        rows = new Map(visible)
      }
      rows.set(id, { ...entry, phase, clientVersion })
    }
    return rows
  }, [entries, refusedIds])
}
