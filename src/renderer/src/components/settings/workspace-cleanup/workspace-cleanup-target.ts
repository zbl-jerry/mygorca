import { hasLocalDesktopHostCapabilities } from '@/app-shell/platform/web-client-location'
import { isMygoRelaySettingsTarget } from '@/runtime/hosts/selection/settings-host-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function canManageWorkspaceCleanup(
  target: RuntimeClientTarget,
  isWebClient?: boolean
): boolean {
  return hasLocalDesktopHostCapabilities(isWebClient) && !isMygoRelaySettingsTarget(target)
}
