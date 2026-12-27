import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentDetectionTarget,
  useDetectedAgents
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { appStoreActions } from '@/store/actions'

// Refresh resolves with cached IDs on failure, including a valid empty list.
function readOutcome(target: AgentDetectionTarget, key: string) {
  if (target.kind === 'local') {
    const inventory = appStoreActions.readLocalAgentInventory(target.worktreeId, true)
    return inventory.contextKey === key ? inventory.state : 'pending'
  }
  return target.kind === 'runtime'
    ? appStoreActions.runtimeAgentInventoryOutcome(key)
    : appStoreActions.remoteAgentInventoryOutcome(key)
}

export function useInstalledAgentRefresh(
  target: AgentDetectionTarget,
  detection: ReturnType<typeof useDetectedAgents>
) {
  const { inventoryKey, detectedIds, isLoading, isRefreshing, refresh } = detection
  const t = useTranslate()
  const active = useRef<symbol | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  useLayoutEffect(() => {
    setFailedKey(null)
    return () => {
      active.current = null
    }
  }, [target, inventoryKey, refresh])

  // A later automatic detection can repair the same inventory without another click.
  useEffect(() => {
    if (inventoryKey && !isLoading && !isRefreshing) {
      const outcome = readOutcome(target, inventoryKey)
      if (outcome !== 'pending') {
        setFailedKey(outcome === 'failed' ? inventoryKey : null)
      }
    }
  }, [target, inventoryKey, detectedIds, isLoading, isRefreshing])

  async function run(): Promise<void> {
    if (!inventoryKey) {
      return
    }
    const current = Symbol()
    active.current = current
    setFailedKey(null)
    try {
      await refresh()
      if (active.current !== current) {
        return
      }
      const outcome = readOutcome(target, inventoryKey)
      if (outcome === 'successful') {
        toast.success(t('web.mygo.refreshed', 'Refreshed'))
      } else if (outcome === 'failed') {
        setFailedKey(inventoryKey)
      }
    } catch {
      if (active.current === current) {
        setFailedKey(inventoryKey)
      }
    }
  }
  return { failed: failedKey !== null && failedKey === inventoryKey, run }
}
