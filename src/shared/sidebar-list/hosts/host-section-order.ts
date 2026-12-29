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
  const knownHostIds = new Set(hostOptionIds)
  const visibleHostIds = new Set(orderedVisibleHostIds)
  // Why: dragging only covers rendered hosts; keep non-rendered SSH/runtime hosts in the saved order so they return in place.
  const savedPlaces = new Set(
    [...workspaceHostOrder, ...hostOptionIds].filter((hostId) => knownHostIds.has(hostId))
  )
  const draggedSaved = [...visibleHostIds].filter((hostId) => savedPlaces.has(hostId))
  const draggedUnsaved = [...visibleHostIds].filter((hostId) => !savedPlaces.has(hostId))
  let next = 0
  const nextOrder = [...savedPlaces].map((hostId) =>
    visibleHostIds.has(hostId) ? draggedSaved[next++] : hostId
  )
  return [...nextOrder, ...draggedUnsaved]
}

function headerLevel(row: Row): number {
  if (row.type !== 'header') {
    return Infinity
  }
  return row.projectGroup || row.repo ? (row.projectGroupDepth ?? 0) : 0
}

function subtreeEnd(list: readonly Row[], headerIndex: number): number {
  const level = headerLevel(list[headerIndex])
  for (let i = headerIndex + 1; i < list.length; i++) {
    if (list[i].type === 'header' && headerLevel(list[i]) <= level) {
      return i
    }
  }
  return list.length
}

function mergeHeaderRow(
  existing: Extract<Row, { type: 'header' }>,
  incoming: Extract<Row, { type: 'header' }>
): Extract<Row, { type: 'header' }> {
  const worktreeIds =
    existing.worktreeIds || incoming.worktreeIds
      ? Array.from(new Set([...(existing.worktreeIds ?? []), ...(incoming.worktreeIds ?? [])]))
      : undefined
  const count =
    existing.hostWorktreeCounts || incoming.hostWorktreeCounts
      ? existing.count + incoming.count
      : Math.max(existing.count, incoming.count)
  return {
    ...existing,
    count,
    ...(worktreeIds ? { worktreeIds } : {})
  }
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
  const result: Row[] = local.map((row): Row =>
    row.type === 'header' && !row.hostId ? { ...row, hostId: LOCAL_EXECUTION_HOST_ID } : row
  )
  const serving = rows.get(servingId) ?? []
  const parentStack: { level: number; key: string }[] = []
  for (const row of serving) {
    if (row.type === 'header') {
      const level = headerLevel(row)
      while (parentStack.length > 0 && parentStack.at(-1)!.level >= level) {
        parentStack.pop()
      }
      const existingIdx = result.findIndex((r) => r.type === 'header' && r.key === row.key)
      if (existingIdx !== -1) {
        const existing = result[existingIdx]
        if (existing.type === 'header') {
          result[existingIdx] = mergeHeaderRow(existing, row)
        }
      } else {
        const parentKey = parentStack.at(-1)?.key
        const parentIdx = parentKey
          ? result.findIndex((r) => r.type === 'header' && r.key === parentKey)
          : -1
        const insertAt = parentIdx !== -1 ? subtreeEnd(result, parentIdx) : result.length
        result.splice(insertAt, 0, row)
      }
      parentStack.push({ level, key: row.key })
      continue
    }
    const ownerKey = parentStack.at(-1)?.key
    const ownerIdx = ownerKey
      ? result.findIndex((r) => r.type === 'header' && r.key === ownerKey)
      : -1
    // Direct entries precede child headers so collapsing a subgroup cannot hide its siblings.
    let insertAt = ownerIdx + 1
    while (insertAt < result.length && result[insertAt].type !== 'header') {
      insertAt++
    }
    result.splice(insertAt, 0, row)
  }
  rows.set(servingId, result)
  rows.delete(LOCAL_EXECUTION_HOST_ID)
  return false
}
