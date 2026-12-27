import type { PreloadApi } from '../../../../../preload/api-types'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeStatus
} from '../../../../../shared/app-lifecycle/computer-awake-mode'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { hasMygoAwake, invokeMygo } from '../mygo'
import { noopUnsubscribe, readJson, SETTINGS_STORAGE_KEY } from '../web-storage'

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
    return { mode: 'off', active: false, unavailable: true }
  }
  const settings = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {
    keepComputerAwakeWhileAgentsRun: false
  })
  return {
    mode: normalizeComputerAwakeMode(
      settings.computerAwakeMode,
      settings.keepComputerAwakeWhileAgentsRun
    ),
    active: false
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
