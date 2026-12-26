import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { Suspense } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '@/web/preload-api/mygo'
import { classifyAppKind } from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const show = useAppStoreFields(
    ['updateStatus', 'dismissedUpdateVersion', 'updateUserInitiatedCycle', 'updateSettingsRun'],
    ({
      updateStatus: status,
      dismissedUpdateVersion: dismissed,
      updateUserInitiatedCycle: initiated,
      updateSettingsRun: settingsRun
    }) =>
      !!classifyAppKind(
        status,
        dismissed,
        initiated,
        isPairedWebClientWindow() && !(selfHosted && hasMygo()),
        settingsRun !== null
      )
  )
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill />
    </Suspense>
  ) : null
})
