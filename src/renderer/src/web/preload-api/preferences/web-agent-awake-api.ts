import type { PreloadApi } from '../../../../../preload/api-types'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeStatus
} from '../../../../../shared/app-lifecycle/computer-awake-mode'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { hasMygoAwake, invokeMygo } from '../mygo'
import { noopUnsubscribe } from '../web-storage'
import { getStoredSettings } from './web-preferences-store'

async function getStatus(): Promise<ComputerAwakeStatus> {
  const native = hasMygoAwake()
  if (native) {
    for (const delay of [0, 1000, 3000]) {
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
      const status = await withTimeout(invokeMygo<ComputerAwakeStatus>('awake.status'), 3000, null)
      if (status) {
        return status
      }
    }
  }
  const settings = native ? undefined : getStoredSettings()
  return {
    mode: normalizeComputerAwakeMode(
      settings?.computerAwakeMode,
      settings?.keepComputerAwakeWhileAgentsRun
    ),
    active: false,
    ...(native ? { unavailable: true } : {})
  }
}

export function createWebAgentAwakeApi(): PreloadApi['agentAwake'] {
  return {
    getStatus,
    needsScreenOn: async () => false,
    onChanged: (listener) => {
      if (!hasMygoAwake()) {
        return noopUnsubscribe
      }
      let revision = 0
      const read = () => {
        const current = ++revision
        void getStatus().then((status) => {
          if (current === revision) {
            listener(status)
          }
        })
      }
      window.addEventListener('mygorca-awake-changed', read)
      window.addEventListener('mygorca-resumed', read)
      return () => {
        revision++
        window.removeEventListener('mygorca-awake-changed', read)
        window.removeEventListener('mygorca-resumed', read)
      }
    }
  }
}
