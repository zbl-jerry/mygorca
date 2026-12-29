import type { ShowPass } from '../../account/computers/phone-pass'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { PrepareMobileDeviceKeyAuth } from '../encryption/mobile-device-key-auth-contract'
import type { RelayHostCloseReason } from '../../../../src/shared/remote-runtime/relay/relay-host-close-reason'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { RelayDialStageSource } from './relay-dial-stage'
import type { DeviceResumeConfirmed } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'

export type MobileRelayRpcSession = RpcClient &
  RelayDialStageSource & {
    // Attach reservation is diagnostics only; rotate against getResumeExpiresAt instead.
    getAttachDeadlineAt(): number | null
    getResumeExpiresAt(): number | null
    getResumeConfirmation(): DeviceResumeConfirmed | null
    /** Resolves once async post-auth resume confirmation settles (or null if the session closed first). */
    whenResumeConfirmed?: () => Promise<DeviceResumeConfirmed | null>
    getFailure(): Error | null
  }

export type MobileRelayRpcSessionOptions = {
  relay: MobileRelayEndpoint
  resumeToken: string
  resumeCredentialVersion: number
  resumeConfirmReqId: string
  deviceToken: string
  desktopPublicKeyB64: string
  requestTimeoutMs?: number
  createSocket?: (url: string, headers?: Record<string, string>) => WebSocket
  onHostCloseReason?: (reason: RelayHostCloseReason) => void
  onLog?: ConnectionLogSink
  /** The paired host, so the capabilities its loaded page declares are advertised too. */
  hostId?: string
  showPass?: ShowPass
  prepareDeviceKeyAuth?: PrepareMobileDeviceKeyAuth
}
