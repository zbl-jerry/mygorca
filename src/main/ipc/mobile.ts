import { formatDeviceKeyFingerprint } from '../runtime/rpc/server/pairing/device-key-fingerprint'
import { usesLegacyE2EE } from '../runtime/rpc/server/pairing/device-sighting'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-group'
import { coordinateMobileQrRequests } from './mobile-qr-request'
import type { RuntimePairingReach } from '../../shared/remote-runtime/pairing/runtime-pairing-reach'
import {
  isPairedMobileDevice,
  isSupersededMobileTokenRow
} from '../runtime/rpc/server/pairing/device-entry'
import { requestMobilePairingOffer } from '../runtime/rpc/server/pairing/pairing-offer-requests'
import {
  listPairingNetworkInterfaces,
  listRuntimeAccessGrants,
  requestRuntimePairingUrl,
  revokeRuntimeAccessGrant
} from '../runtime/rpc/server/pairing/runtime-access-sharing'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { encodeMobilePairingQr } from '#shared/remote-runtime/pairing/mobile-pairing-qr'
import { usesOlderPairingMethod } from '../runtime/rpc/server/pairing/pairing-ticket-exchange'
import { MOBILE_PAIRING_OFFER_TTL_MS } from '../runtime/rpc/server/pairing/pairing-offer-expiry'
import {
  getWebSocketPort,
  inspectWindowsMobileFirewall,
  repairWindowsMobileFirewall,
  type WindowsMobileFirewallEnvironment
} from '../runtime/rpc/server/pairing/network/windows-mobile-firewall'

export function registerMobileHandlers(
  rpcServer: OrcaRuntimeRpcServer,
  firewallEnvironment: WindowsMobileFirewallEnvironment,
  isWindowRenderer: (sender: Parameters<IpcHandleListener>[0]['sender']) => boolean,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('mobile:listNetworkInterfaces', () => listPairingNetworkInterfaces(rpcServer))

  ipc.handle(
    'mobile:getPairingQR',
    coordinateMobileQrRequests(async (args, isCurrent) => {
      const offer = await requestMobilePairingOffer(rpcServer, {
        address: args.address,
        connectionMode: args.connectionMode,
        localPath: args.localPath,
        rotate: args.rotate,
        rotateFromDeviceId: args.rotateFromDeviceId,
        isCurrent,
        offerTtlMs: MOBILE_PAIRING_OFFER_TTL_MS
      })
      if (!isCurrent()) {
        return { available: false as const }
      }
      if (!offer.available) {
        // Preserve relay mint failures instead of silently presenting a LAN offer under the Relay label.
        return {
          available: false as const,
          reason: offer.reason,
          guidance: offer.guidance,
          ...(offer.relayFailure ? { relayFailure: offer.relayFailure } : {})
        }
      }

      const qr = await encodeMobilePairingQr(offer.pairingUrl)

      return {
        available: true as const,
        ...qr,
        ...(qr.qrDataUrl === null ? { qrError: 'encoding_failed' as const } : {}),
        pairingUrl: offer.pairingUrl,
        endpoint: offer.endpoint,
        deviceId: offer.deviceId,
        connectionMode: offer.connectionMode,
        expiresAt: offer.offerExpiresAt
      }
    })
  )

  ipc.handle(
    'mobile:getRuntimePairingUrl',
    (_event, args?: { address?: string; rotate?: boolean; reach?: RuntimePairingReach }) =>
      requestRuntimePairingUrl(rpcServer, args)
  )

  ipc.handle('mobile:listDevices', () => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { devices: [] }
    }
    const all = registry.listDevices()
    return {
      devices: all
        .filter((d) => isPairedMobileDevice(d) && !isSupersededMobileTokenRow(d, all))
        .map((d) => {
          const keyFingerprint = formatDeviceKeyFingerprint(d.devicePublicKeyB64)
          return {
            deviceId: d.deviceId,
            name: d.name,
            pairedAt: d.pairedAt,
            lastSeenAt: d.lastSeenAt,
            usesLegacyEncryption: usesLegacyE2EE(d),
            ...(d.accountPhone ? { signedIn: true as const } : {}),
            ...(usesOlderPairingMethod(d, all) ? { olderPairingMethod: true as const } : {}),
            ...(keyFingerprint ? { keyFingerprint } : {})
          }
        })
    }
  })

  ipc.handle('mobile:listRuntimeAccessGrants', () => listRuntimeAccessGrants(rpcServer))

  ipc.handle('mobile:revokeDevice', async (_event, args: { deviceId: string }) => {
    const registry = rpcServer.getDeviceRegistry()
    if (!registry) {
      return { revoked: false }
    }
    const { revoked, ...rest } = await rpcServer.revokeMobileDevice(args.deviceId)
    if (
      !revoked &&
      registry.isReadable() &&
      !registry.listDevices({ fresh: true }).some((device) => device.deviceId === args.deviceId)
    ) {
      return { revoked: false, alreadyRevoked: true }
    }
    return { revoked, ...rest }
  })

  ipc.handle('mobile:revokeRuntimeAccess', (_event, args: { deviceId: string }) =>
    revokeRuntimeAccessGrant(rpcServer, args.deviceId)
  )

  ipc.handle('mobile:getWindowsFirewallStatus', (_event, args?: { address?: string }) => {
    const port = getWebSocketPort(rpcServer.getWebSocketEndpoint())
    return inspectWindowsMobileFirewall(port, args?.address, firewallEnvironment)
  })

  ipc.handle('mobile:repairWindowsFirewall', (event) => {
    if (!isWindowRenderer(event.sender)) {
      return { ok: false as const, reason: 'unsupported' as const }
    }
    // Firewall repair derives privileged inputs from runtime state, never renderer payloads.
    const port = getWebSocketPort(rpcServer.getWebSocketEndpoint())
    return repairWindowsMobileFirewall(port, firewallEnvironment)
  })
}
