import { useEffect, useState } from 'react'
import type { MygoDesktopUpdateState as DesktopUpdateState } from '@/web/preload-api/app/web-updater-api'
import { invokeMygo } from '@/web/mygo'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'

export function isMygoUpdateBusy(state: DesktopUpdateState): boolean {
  return state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'installing'
}

export function useMygoUpdateState(enabled: boolean) {
  const [state, setState] = useState<DesktopUpdateState | null>()
  const [attempt, setAttempt] = useState(0)
  const retry = () => {
    setState(undefined)
    setAttempt((value) => value + 1)
  }

  useEffect(() => {
    if (!enabled) {
      return
    }
    let acceptSnapshot = true
    void withTimeout(invokeMygo<DesktopUpdateState>('update.status'), 5000, null).then((next) => {
      if (acceptSnapshot) {
        setState(next)
      }
    })
    const onUpdateState = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: DesktopUpdateState = event.detail
      if (detail && typeof detail === 'object') {
        acceptSnapshot = false
        setState(detail)
      }
    }
    window.addEventListener('mygorca-update-state', onUpdateState)
    return () => {
      acceptSnapshot = false
      window.removeEventListener('mygorca-update-state', onUpdateState)
    }
  }, [enabled, attempt])

  return [state, setState, retry] as const
}
