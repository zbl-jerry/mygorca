import type { SettingsSearchEntry } from '../search/settings-search'
import { getAdvancedNetworkSearchEntries } from './network/advanced-network-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { translate } from '@/i18n/i18n'
import { selfHosted } from '@/lib/self-hosted'
import { hasMygo } from '@/web/mygo'
import { searchKeywords } from '../search/settings-search-keywords'

export const getSelfHostedAdvancedSearchEntriesByKey = createLocalizedCatalog(() => ({
  hostProxy: {
    title: translate('web.mygo.hostProxyTitle', 'Host proxy'),
    description: translate(
      'auto.components.settings.AdvancedPane.networkDescription',
      'App-level network routing for proxies and corporate environments.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.advanced.search.f98a60af11', 'proxy', { aliases: ['代理'] }],
      ['web.mygo.hostProxyTitle', 'Host proxy', { aliases: ['host proxy', '主机代理'] }],
      ['auto.components.settings.advanced.search.48a1c8f534', 'http'],
      ['auto.components.settings.appearance.search.3a9b69d734', 'system'],
      ['auto.components.settings.agents.search.manual', 'manual'],
      ['auto.components.settings.advanced.search.4d44352eea', 'network', { aliases: ['网络'] }]
    ])
  },
  claudeProfiles: {
    title: translate('web.mygo.claudeProfilesTitle', 'Claude Code profiles'),
    description: translate(
      'web.mygo.claudeProfilesDescription',
      'Configure Claude provider URLs, models, and API keys for this host through environment variables. Default ~/.claude settings and the system Claude CLI stay in use.'
    ),
    keywords: searchKeywords([
      [
        'auto.components.settings.accounts.search.e14049e1a8',
        'claude',
        { aliases: ['claude code'] }
      ],
      ['settings.advanced.search.keywords.profile', 'profile', { aliases: ['profiles', '配置'] }],
      ['settings.advanced.search.keywords.gateway', 'gateway', { aliases: ['网关'] }],
      ['auto.components.settings.repository.search.fa3131f223', 'model']
    ])
  },
  desktopUpdates: {
    title: translate('web.mygo.updatesTitle', 'Desktop updates & recovery'),
    description: translate(
      'web.mygo.updatesDescription',
      'Signed self-hosted desktop updates with pre-install profile snapshots and post-update verification.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.update', 'update', { aliases: ['更新'] }],
      ['auto.components.settings.advanced.search.e61ed8ab33', 'updates'],
      [
        'settings.advanced.search.keywords.desktopUpdates',
        'desktop updates',
        { aliases: ['桌面端更新'] }
      ],
      ['settings.advanced.search.keywords.recovery', 'recovery', { aliases: ['恢复'] }],
      ['settings.advanced.search.keywords.snapshot', 'snapshot', { aliases: ['快照'] }]
    ])
  },
  externalVoice: {
    title: translate('web.mygo.externalVoice', 'External voice input'),
    description: translate(
      'web.mygo.voiceHint',
      'Use the shortcut configured in your input method. Fn may require a physical HID key. Other shortcuts may trigger system actions.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.voice.pane.search.7640ed9848', 'voice', { aliases: ['语音'] }],
      ['web.mygo.externalVoice', 'External voice input', { aliases: ['外部语音', '外部语音输入'] }],
      ['auto.components.settings.voice.pane.search.089d31a45b', 'dictation', { aliases: ['听写'] }],
      ['auto.components.settings.input.search.b51d47ceb7', 'input'],
      [
        'auto.components.settings.appearance.search.0c83659f48',
        'shortcut',
        { aliases: ['hotkey', '快捷键'] }
      ]
    ])
  },
  externalTools: {
    title: translate('web.mygo.externalTools', 'External automation tools'),
    description: translate(
      'web.mygo.toolsHint',
      'Install separately. Review copied commands before running them on the intended host.'
    ),
    keywords: searchKeywords([
      [
        'web.mygo.externalTools',
        'External automation tools',
        { aliases: ['ego', 'ego lite', 'cua', 'cua driver', '外部工具', '外部自动化工具'] }
      ],
      [
        'auto.components.settings.appearance.search.58f4e22fa2',
        'automation',
        { aliases: ['自动化'] }
      ]
    ])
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
