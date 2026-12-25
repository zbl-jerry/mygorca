import { createHash } from 'node:crypto'
import type { MobilePushRegisterInput } from '../../../shared/notifications/mobile-push-contract'

/** Every host hashes the phone's native token the same way, so the digest names one phone across hosts. */
export function mobilePushTokenDigest(
  input: Pick<MobilePushRegisterInput, 'platform' | 'token'>
): string {
  return createHash('sha256').update(`${input.platform}\0${input.token}`).digest('base64url')
}

/** Only hosts using the same gateway can suppress a duplicate push for this phone. */
export function pushCoverageDigest(registration: {
  tokenDigest?: string
  gatewayOrigin?: string
}): string | undefined {
  const { tokenDigest, gatewayOrigin } = registration
  return gatewayOrigin && tokenDigest
    ? createHash('sha256').update(`${gatewayOrigin}\0${tokenDigest}`).digest('base64url')
    : tokenDigest
}
