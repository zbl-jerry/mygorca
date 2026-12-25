import { pushConfigured } from '../../distribution'
import type { Translate } from '../../i18n/mobile-i18n'

export function privateAlertDescription(t: Translate): string {
  return pushConfigured
    ? t(
        'onboarding.onboardingPage.privatePushLine',
        'Your server can send alerts through Google when an agent finishes or needs your input.'
      )
    : t(
        'onboarding.onboardingPage.liveAlertsLine',
        'Get alerts when an agent finishes or needs your input. Keep Mygorca open and connected to your host to receive them.'
      )
}
