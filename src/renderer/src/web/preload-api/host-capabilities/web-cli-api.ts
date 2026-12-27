import type { PreloadApi } from '../../../../../preload/api-types'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '../mygo'
import { getBrowserPlatform } from '../web-storage'

export function createCliApi(): NonNullable<Partial<PreloadApi>['cli']> {
  const commandName = selfHosted
    ? 'mygorca'
    : getBrowserPlatform() === 'linux'
      ? 'orca-ide'
      : 'orca'
  const detail = selfHosted
    ? hasMygo()
      ? "Install the 'mygorca' CLI from the Host → Install 'mygorca' CLI… menu, or manage it on the server."
      : 'CLI registration is managed on the Mygorca server, not in the web browser.'
    : 'CLI registration is managed on the Orca server, not in the web browser.'
  const status = {
    platform: getBrowserPlatform(),
    commandName,
    commandPath: null,
    pathDirectory: null,
    pathConfigured: false,
    launcherPath: null,
    installMethod: null,
    supported: false,
    state: 'unsupported',
    currentTarget: null,
    unsupportedReason: 'launch_mode_unavailable',
    detail
  } as const
  return {
    getInstallStatus: () => Promise.resolve(status),
    install: () => Promise.resolve(status),
    remove: () => Promise.resolve(status),
    getWslInstallStatus: (_args?: { distro?: string | null }) => Promise.resolve(status),
    installWsl: (_args?: { distro?: string | null }) => Promise.resolve(status),
    removeWsl: (_args?: { distro?: string | null }) => Promise.resolve(status)
  } as NonNullable<Partial<PreloadApi>['cli']>
}
