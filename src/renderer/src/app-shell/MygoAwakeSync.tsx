import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { invokeMygo } from '@/web/preload-api/mygo'
import { normalizeComputerAwakeMode } from '../../../shared/app-lifecycle/computer-awake-mode'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'

function showAwakeError(): void {
  toast.error(
    translate(
      'settings.keepAwake.failed',
      'Keep awake is unavailable. Check the local desktop connection.'
    )
  )
}

let revision = 0
function syncAwake(request: string): void {
  const current = ++revision
  void invokeMygo<void>('awake.set', `${current}:${request}`).catch(() => {
    if (current === revision) {
      showAwakeError()
    }
  })
}

export function MygoAwakeSync(): null {
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
  const request = useAppStoreKey('settings', (settings) => {
    const mode = normalizeComputerAwakeMode(
      settings?.computerAwakeMode,
      settings?.keepComputerAwakeWhileAgentsRun
    )
    return blocked || mode === 'off' ? 'off' : settings?.keepScreenOn ? `${mode}-display` : mode
  })
  useEffect(() => {
    window.addEventListener('mygorca-awake-error', showAwakeError)
    return () => {
      window.removeEventListener('mygorca-awake-error', showAwakeError)
      syncAwake('off')
    }
  }, [])
  useEffect(() => {
    syncAwake(request)
  }, [request])
  return null
}
