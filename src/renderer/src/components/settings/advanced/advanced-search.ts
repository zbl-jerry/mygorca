import type { SettingsSearchEntry } from '../search/settings-search'
import { getAdvancedNetworkSearchEntries } from './network/advanced-network-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { translate } from '@/i18n/i18n'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '@/web/preload-api/mygo'
import { searchKeywords } from '../search/settings-search-keywords'

const getSelfHostedAdvancedSearchEntriesByKey = createLocalizedCatalog(() => ({
  hostProxy: {
    title: translate('web.mygo.hostProxyTitle', 'Host proxy'),
    description: translate(
      'auto.components.settings.AdvancedPane.networkDescription',
      'App-level network routing for proxies and corporate environments.'
    ),
    keywords: [
      'proxy',
      'host proxy',
      'http',
      'system',
      'manual',
      '代理',
      '主机代理',
      'network',
      '网络'
    ]
  },
  claudeProfiles: {
    title: translate('web.mygo.claudeProfilesTitle', 'Claude Code profiles'),
    description: translate(
      'web.mygo.claudeProfilesDescription',
      'Configure Claude gateways and credentials for this host.'
    ),
    keywords: [
      'claude',
      'claude code',
      'profile',
      'profiles',
      'gateway',
      'token',
      'model',
      '配置',
      '网关'
    ]
  },
  desktopUpdates: {
    title: translate('web.mygo.updatesTitle', 'Desktop updates & recovery'),
    description: translate(
      'web.mygo.updatesDescription',
      'Signed self-hosted desktop updates with pre-install profile snapshots and post-update verification.'
    ),
    keywords: [
      'update',
      'updates',
      'desktop updates',
      'recovery',
      'snapshot',
      '桌面端更新',
      '更新',
      '恢复',
      '快照'
    ]
  },
  externalVoice: {
    title: translate('web.mygo.externalVoice', 'External voice input'),
    description: translate(
      'web.mygo.voiceHint',
      'Use the shortcut configured in your input method. Fn may require a physical HID key. Other shortcuts may trigger system actions.'
    ),
    keywords: [
      'voice',
      'dictation',
      'input',
      'shortcut',
      'hotkey',
      '语音',
      '外部语音',
      '外部语音输入',
      '听写',
      '快捷键'
    ]
  },
  externalTools: {
    title: translate('web.mygo.externalTools', 'External automation tools'),
    description: translate(
      'web.mygo.toolsHint',
      'Install separately. Review copied commands before running them on the intended host.'
    ),
    keywords: [
      'ego',
      'ego lite',
      'cua',
      'cua driver',
      'automation',
      '外部工具',
      '外部自动化工具',
      '自动化'
    ]
  }
}))

export const getAdvancedSearchEntry = createLocalizedCatalog(
  () =>
    ({
      http1Compatibility: {
        title: translate(
          'auto.components.settings.advanced.search.11eea3da72',
          'HTTP/1.1 Compatibility'
        ),
        description: translate(
          'auto.components.settings.advanced.search.585f56fae0',
          'Use HTTP/1.1 for Electron networking when HTTP/2 fails behind a proxy.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.advanced.search.e04e9db503', 'advanced'],
          ['auto.components.settings.advanced.search.2b4d26d11e', 'networking'],
          ['auto.components.settings.advanced.search.4d44352eea', 'network'],
          ['auto.components.settings.advanced.search.48a1c8f534', 'http'],
          ['auto.components.settings.advanced.search.4b4ae4345a', 'http2'],
          ['auto.components.settings.advanced.search.a0f71bd909', 'http/2'],
          ['auto.components.settings.advanced.search.f8ff125ebe', 'http1'],
          ['auto.components.settings.advanced.search.621233008b', 'http/1.1'],
          ['auto.components.settings.advanced.search.65bf6af262', 'compatibility'],
          ['auto.components.settings.advanced.search.f98a60af11', 'proxy'],
          ['auto.components.settings.advanced.search.4383251647', 'vpn'],
          ['auto.components.settings.advanced.search.79e0947e95', 'support'],
          ['auto.components.settings.advanced.search.6576fce4d2', 'troubleshooting'],
          ['auto.components.settings.advanced.search.e61ed8ab33', 'updates'],
          ['auto.components.settings.advanced.search.a7002e1ac4', 'updater']
        ])
      },
      uninstall: {
        title: translate('settings.uninstall.title', 'Uninstall Orca'),
        description: translate(
          'settings.uninstall.searchDescription',
          'Remove agent hooks, the orca command, the orca serve server and hooks on SSH hosts.'
        ),
        keywords: searchKeywords([
          ['settings.uninstall.keywords.uninstall', 'uninstall'],
          ['settings.uninstall.keywords.remove', 'remove'],
          ['settings.uninstall.keywords.delete', 'delete'],
          ['settings.uninstall.keywords.cleanup', 'cleanup'],
          ['settings.uninstall.keywords.hooks', 'hooks']
        ])
      },
      deleteAccount: {
        title: translate('settings.deleteAccount.title', 'Delete Orca account'),
        description: translate(
          'settings.deleteAccount.description',
          'Permanently deletes your Orca account and its cloud data.'
        ),
        keywords: searchKeywords([
          ['settings.deleteAccount.keywords.deleteAccount', 'delete account'],
          ['settings.deleteAccount.keywords.removeAccount', 'remove account'],
          ['settings.deleteAccount.keywords.erase', 'erase'],
          ['settings.deleteAccount.keywords.closeAccount', 'close account'],
          ['settings.deleteAccount.keywords.gdpr', 'GDPR']
        ])
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getAdvancedPaneSearchEntries(
  options: { includeDeleteAccount?: boolean; isWebClient?: boolean; isMac?: boolean } = {}
): SettingsSearchEntry[] {
  if (selfHosted && (options.isWebClient ?? isWebClientLocation())) {
    const entries = getSelfHostedAdvancedSearchEntriesByKey()
    const mygo = hasMygo()
    const mac = options.isMac ?? isMacUserAgent()
    return [
      ...getAdvancedNetworkSearchEntries(),
      entries.hostProxy,
      entries.claudeProfiles,
      ...(mygo ? [entries.desktopUpdates] : []),
      ...(mygo && mac ? [entries.externalVoice] : []),
      entries.externalTools
    ]
  }
  return [
    ...getAdvancedNetworkSearchEntries(),
    getAdvancedSearchEntry().http1Compatibility,
    getAdvancedSearchEntry().uninstall,
    ...(options.includeDeleteAccount ? [getAdvancedSearchEntry().deleteAccount] : [])
  ]
}
