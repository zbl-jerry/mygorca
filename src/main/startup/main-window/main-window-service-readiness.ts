import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'

/** Keep ordered, specific diagnostics for partially initialized windows. */
const MAIN_WINDOW_SERVICE_REQUIREMENTS = [
  ['store', 'Store must be initialized before opening the main window'],
  ['runtime', 'Runtime must be initialized before opening the main window'],
  ['stats', 'Stats must be initialized before opening the main window'],
  [
    'rateLimits',
    'Rate limit service must be initialized before opening the main window',
    'provider'
  ],
  ['automations', 'Automation service must be initialized before opening the main window'],
  [
    'codexAccounts',
    'Codex account service must be initialized before opening the main window',
    'provider'
  ],
  [
    'codexRuntimeHome',
    'Codex runtime home service must be initialized before opening the main window',
    'provider'
  ],
  [
    'claudeAccounts',
    'Claude account service must be initialized before opening the main window',
    'provider'
  ],
  [
    'claudeRuntimeAuth',
    'Claude runtime auth service must be initialized before opening the main window',
    'provider'
  ]
] as const

type MainWindowServiceKey = (typeof MAIN_WINDOW_SERVICE_REQUIREMENTS)[number][0] | 'keybindings'

export function requireMainWindowServices<T extends Record<MainWindowServiceKey, unknown>>(
  services: T
): T & { keybindings: NonNullable<T['keybindings']> } {
  const selfHosted = isSelfHostedBuild()
  for (const [key, message, scope] of MAIN_WINDOW_SERVICE_REQUIREMENTS) {
    if (selfHosted && scope === 'provider') {
      continue
    }
    if (!services[key]) {
      throw new Error(message)
    }
  }
  const keybindings: T['keybindings'] = services.keybindings
  if (!keybindings) {
    throw new Error('Keybinding service must be initialized before opening the main window')
  }
  return { ...services, keybindings }
}
