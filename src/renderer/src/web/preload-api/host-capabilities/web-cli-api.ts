import type { PreloadApi } from '../../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '../mygo'
import { getBrowserPlatform } from '../web-storage'

export function createCliApi(): NonNullable<Partial<PreloadApi>['cli']> {
  const getStatus = () => {
    const commandName = selfHosted
      ? 'mygorca'
      : getBrowserPlatform() === 'linux'
        ? 'orca-ide'
        : 'orca'
    const detail = selfHosted
      ? hasMygo()
        ? translate(
            'web.mygo.cliInstallHintMygo',
            "Install the 'mygorca' CLI from the Host → Install 'mygorca' CLI… menu, or manage it on the server."
          )
        : translate(
            'web.mygo.cliInstallHintWeb',
            'CLI registration is managed on the Mygorca server, not in the web browser.'
          )
      : 'CLI registration is managed on the Orca server, not in the web browser.'
    return {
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
  }
  return {
    getInstallStatus: () => Promise.resolve(getStatus()),
    install: () => Promise.resolve(getStatus()),
    remove: () => Promise.resolve(getStatus()),
    getWslInstallStatus: (_args?: { distro?: string | null }) => Promise.resolve(getStatus()),
    installWsl: (_args?: { distro?: string | null }) => Promise.resolve(getStatus()),
    removeWsl: (_args?: { distro?: string | null }) => Promise.resolve(getStatus())
  } as NonNullable<Partial<PreloadApi>['cli']>
}
