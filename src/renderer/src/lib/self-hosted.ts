import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'
export const selfHosted = isSelfHostedBuild()

const omittedSettings = new Set([
  'accounts',
  'computer-use',
  'browser',
  'voice',
  'privacy',
  'shared-links',
  'share-skills',
  'artifacts'
])
export function availableSettingsSection(section: { id: string }): boolean {
  return !selfHosted || !omittedSettings.has(section.id)
}
