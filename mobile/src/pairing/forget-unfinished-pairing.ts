import { Alert } from 'react-native'
import type { Translate } from '../i18n/mobile-i18n'
import {
  forgetUnfinishedRelayPairing,
  UnfinishedRelayPairingError
} from './mobile-relay-pairing-journal-store'

export function offerToForgetUnfinishedPairing(error: unknown, t: Translate): void {
  if (!(error instanceof UnfinishedRelayPairingError)) {
    return
  }
  Alert.alert(
    t('app.pairing.unfinished', 'Unfinished pairing'),
    t(
      'app.pairing.forgetWarning',
      'Reconnect to the previous computer and retry to finish pairing. Forgetting removes the local recovery key. It does not revoke access on that computer. You may need a new code.'
    ),
    [
      { text: t('app.pairing.keep', 'Keep pairing'), style: 'cancel' },
      {
        text: t('app.pairing.forget', 'Forget unfinished pairing'),
        style: 'destructive',
        onPress: () => {
          void forgetUnfinishedRelayPairing(error.journalId).then(
            () => Alert.alert(t('app.pairing.retry', 'Retry pairing with a valid code.')),
            () => Alert.alert(t('app.pairing.forgetFailed', 'Could not forget pairing. Try again.'))
          )
        }
      }
    ]
  )
}
