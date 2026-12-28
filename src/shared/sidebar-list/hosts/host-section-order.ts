import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'
import type { HostSectionOption } from './host-section-rows'

export function orderHostSectionOptions(
  hostOptions: readonly HostSectionOption[],
  workspaceHostOrder: readonly ExecutionHostId[] = []
): HostSectionOption[] {
  if (workspaceHostOrder.length === 0 || hostOptions.length <= 1) {
    return [...hostOptions]
  }
  const hostById = new Map(hostOptions.map((host) => [host.id, host]))
  const ordered: HostSectionOption[] = []
  const seen = new Set<ExecutionHostId>()
  for (const hostId of workspaceHostOrder) {
    const host = hostById.get(hostId)
    if (!host || seen.has(host.id)) {
      continue
    }
    ordered.push(host)
    seen.add(host.id)
  }
  // Append newly discovered hosts even when persisted preferences predate them.
  for (const host of hostOptions) {
    if (seen.has(host.id)) {
      continue
    }
    ordered.push(host)
  }
  return ordered
}

/** The saved order after dragging the rendered hosts; hosts not rendered keep their saved place. */
export function mergeDraggedHostSectionOrder(
  orderedVisibleHostIds: readonly ExecutionHostId[],
  workspaceHostOrder: readonly ExecutionHostId[],
  hostOptionIds: readonly ExecutionHostId[]
): ExecutionHostId[] {
  const visibleHostIds = new Set(orderedVisibleHostIds)
  const knownHostIds = new Set(hostOptionIds)
  const nextOrder: ExecutionHostId[] = [...orderedVisibleHostIds]
  const seen = new Set(nextOrder)
  // Why: dragging only covers rendered hosts; keep non-rendered SSH/runtime hosts in the saved order so they return in place.
  for (const hostId of [...workspaceHostOrder, ...hostOptionIds]) {
    if (!knownHostIds.has(hostId) || visibleHostIds.has(hostId) || seen.has(hostId)) {
      continue
    }
    nextOrder.push(hostId)
    seen.add(hostId)
  }
  return nextOrder
}

// Fold only the desktop's serving route, after localizing project actions to their original owner.
export function foldLocalSection(
  rows: Map<ExecutionHostId, Row[]>,
  content: Set<ExecutionHostId>,
  servingId: ExecutionHostId | undefined
): boolean {
  const local = rows.get(LOCAL_EXECUTION_HOST_ID)
  if (!servingId || !local) {
    return false
  }
  if (content.size === 2 && content.has(LOCAL_EXECUTION_HOST_ID) && content.has(servingId)) {
    return true
  }
  const owned = local.map((row): Row =>
    row.type === 'header' && !row.hostId ? { ...row, hostId: LOCAL_EXECUTION_HOST_ID } : row
  )
  const seenHeaders = new Set(owned.filter((row) => row.type === 'header').map((row) => row.key))
  const servingRows = (rows.get(servingId) ?? []).filter(
    (row) => row.type !== 'header' || !seenHeaders.has(row.key)
  )
  rows.set(servingId, owned.concat(servingRows))
  rows.delete(LOCAL_EXECUTION_HOST_ID)
  return false
}
