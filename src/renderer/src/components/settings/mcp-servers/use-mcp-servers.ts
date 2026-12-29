// The picked host's MCP servers for Settings: its list and the servers found in its agents, re-read
// whenever any client changes them, plus one problems check per page visit.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { sameBotToolSettings, type BotToolProblem } from '#shared/bot-tools'
import type { DiscoveredMcpServer } from '../../../../../shared/mcp-servers/mcp-servers'
import { onMcpServersChanged } from '@/lib/mcp-servers-changed-window-event'
import { runWithFinally } from '@/lib/run-with-finally'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  discoverMcpServers,
  readMcpServerList,
  readMcpServerProblems,
  type McpServerList
} from '@/runtime/mcp-servers/mcp-servers-client'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'

type CheckScope = 'refresh' | { id: string; agent: 'claude' | 'codex' }

export type McpServersState = {
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
  readingList: boolean
  refreshing: boolean
  checkedServerId: string | null
  checkError: string | null
  checkingProblems: boolean
  reload: () => void
  refresh: () => Promise<boolean>
  checkProblems: (scope?: CheckScope) => Promise<Record<string, BotToolProblem> | null>
  /** Drops what a check found, or is still finding, for a server whose saved values changed. */
  forgetProblem: (id: string) => void
}

type HostScopedState = {
  hostId: string
  list: McpServerList | null
  discovered: DiscoveredMcpServer[]
  problems: Record<string, BotToolProblem>
  error: string | null
}

function emptyState(hostId: string): HostScopedState {
  return { hostId, list: null, discovered: [], problems: {}, error: null }
}

function pruneStaleProblems(
  previousList: McpServerList | null,
  nextList: McpServerList,
  problems: Record<string, BotToolProblem>
): Record<string, BotToolProblem> {
  const keys = Object.keys(problems)
  if (keys.length === 0) {
    return problems
  }
  const previousById = new Map((previousList?.servers ?? []).map((server) => [server.id, server]))
  const nextById = new Map(nextList.servers.map((server) => [server.id, server]))
  let changed = false
  const kept: Record<string, BotToolProblem> = {}
  for (const id of keys) {
    const server = nextById.get(id)
    const previous = previousById.get(id)
    if (server && (!previous || sameBotToolSettings(previous, server))) {
      kept[id] = problems[id]!
    } else {
      changed = true
    }
  }
  return changed ? kept : problems
}

/**
 * `withChecks`: also the servers found in the host's agents and one problems check, which starts the
 * servers; only the list page shows them.
 */
export function useMcpServers(target: RuntimeClientTarget, withChecks = false): McpServersState {
  const host = useStableMcpTarget(target)
  const hostId = getRuntimeTargetHostId(host)
  const [state, setState] = useState<HostScopedState>(() => emptyState(hostId))
  const [readingList, setReadingList] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [checkedServerId, setCheckedServerId] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const refreshGeneration = useRef(0)
  const [checkingProblems, setCheckingProblems] = useState(false)
  // Only the newest read lands: a slow one must not overwrite a later change.
  const generation = useRef(0)
  const problemsRequestRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // A check the page started itself (a server's connection check) lets go with the page too.
      problemsRequestRef.current?.abort()
    }
  }, [])

  const cancelActiveProblemsCheck = useCallback(() => {
    problemsRequestRef.current?.abort()
    problemsRequestRef.current = null
  }, [])

  const readList = useCallback((): Promise<boolean> => {
    const current = ++generation.current
    setReadingList(true)
    const discovery = withChecks
      ? discoverMcpServers(host).then(
          (items) => ({ items, error: null }),
          (error: unknown) => ({ items: null, error: botToolErrorMessage(error) })
        )
      : { items: [], error: null }
    return Promise.all([readMcpServerList(host), discovery])
      .then(
        ([nextList, nextDiscovered]) => {
          if (mountedRef.current && generation.current === current) {
            setState((prev) => {
              const base = prev.hostId === hostId ? prev : emptyState(hostId)
              return {
                hostId,
                list: nextList,
                discovered: nextDiscovered.items ?? base.discovered,
                problems: pruneStaleProblems(base.list, nextList, base.problems),
                error: nextDiscovered.error
              }
            })
          }
          return !nextDiscovered.error
        },
        (caught: unknown) => {
          if (mountedRef.current && generation.current === current) {
            const message = botToolErrorMessage(caught)
            setState((prev) => {
              const base = prev.hostId === hostId ? prev : emptyState(hostId)
              return { ...base, hostId, error: message }
            })
          }
          return false
        }
      )
      .finally(() => {
        if (mountedRef.current && generation.current === current) {
          setReadingList(false)
        }
      })
  }, [host, hostId, withChecks])

  const reload = useCallback(() => {
    cancelActiveProblemsCheck()
    setCheckingProblems(false)
    setCheckedServerId(null)
    setCheckError(null)
    return readList()
  }, [cancelActiveProblemsCheck, readList])

  const checkProblems = useCallback(
    async (scope?: CheckScope): Promise<Record<string, BotToolProblem> | null> => {
      const detail = typeof scope === 'object' ? scope : undefined
      cancelActiveProblemsCheck()
      const request = new AbortController()
      problemsRequestRef.current = request
      setCheckedServerId(null)
      setCheckError(null)
      setCheckingProblems(true)
      return readMcpServerProblems(host, {
        ...(detail ? { ids: [detail.id], agent: detail.agent } : {}),
        signal: request.signal
      })
        .then((found) => {
          if (mountedRef.current && problemsRequestRef.current === request) {
            setCheckedServerId(detail?.id ?? null)
            setState((prev) => {
              const base = prev.hostId === hostId ? prev : emptyState(hostId)
              if (!detail) {
                return { ...base, hostId, problems: found }
              }
              const nextProblems = { ...base.problems }
              const { id } = detail
              if (found[id]) {
                nextProblems[id] = found[id]
              } else {
                delete nextProblems[id]
              }
              return { ...base, hostId, problems: nextProblems }
            })
            return found
          }
          return null
        })
        .catch((error: unknown) => {
          if (scope && mountedRef.current && problemsRequestRef.current === request) {
            setCheckedServerId(detail?.id ?? null)
            setCheckError(botToolErrorMessage(error))
          }
          return null
        })
        .finally(() => {
          if (mountedRef.current && problemsRequestRef.current === request) {
            problemsRequestRef.current = null
          }
          if (mountedRef.current && problemsRequestRef.current === null) {
            setCheckingProblems(false)
          }
        })
    },
    [cancelActiveProblemsCheck, host, hostId]
  )

  const forgetProblem = useCallback(
    (id: string) => {
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
      setCheckedServerId(null)
      setState((prev) => {
        if (prev.hostId !== hostId || !prev.problems[id]) {
          return prev
        }
        const problems = { ...prev.problems }
        delete problems[id]
        return { ...prev, problems }
      })
    },
    [cancelActiveProblemsCheck, hostId]
  )

  const refresh = useCallback(async () => {
    const current = ++refreshGeneration.current
    setRefreshing(true)
    const list = reload()
    const read = generation.current
    return runWithFinally(
      async () => {
        // A changed server must be pruned before applying its new check, never afterwards.
        if (!(await list) || !mountedRef.current || read !== generation.current) {
          return false
        }
        return !withChecks || (await checkProblems('refresh')) !== null
      },
      () => {
        if (mountedRef.current && refreshGeneration.current === current) {
          setRefreshing(false)
        }
      }
    )
  }, [checkProblems, reload, withChecks])

  useEffect(() => {
    refreshGeneration.current++
    setRefreshing(false)
    setState(emptyState(hostId))
    void reload()
    const stopChanged = onMcpServersChanged(reload, hostId)
    if (host.kind !== 'environment') {
      return stopChanged
    }
    const stopContact = subscribeRuntimeHostContactRegained(host.environmentId, reload)
    return () => {
      stopChanged()
      stopContact()
    }
  }, [host, hostId, reload])

  useEffect(() => {
    if (withChecks) {
      void checkProblems()
    }
    return () => {
      cancelActiveProblemsCheck()
      setCheckingProblems(false)
    }
  }, [cancelActiveProblemsCheck, checkProblems, withChecks])

  const scoped = state.hostId === hostId ? state : emptyState(hostId)
  return {
    list: scoped.list,
    discovered: scoped.discovered,
    problems: scoped.problems,
    error: scoped.error ?? (withChecks ? checkError : null),
    readingList,
    checkedServerId: state.hostId === hostId ? checkedServerId : null,
    checkError,
    refreshing,
    checkingProblems,
    reload,
    refresh,
    checkProblems,
    forgetProblem
  }
}

/** One target object per host, so effects keyed by it run once per host, not once per render. */
export function useStableMcpTarget(target: RuntimeClientTarget): RuntimeClientTarget {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  return useMemo(
    () => (environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }),
    [environmentId]
  )
}
