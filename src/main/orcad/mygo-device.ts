import { checkRelayOwner } from './runtime-relay/session'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file'
import { join } from 'node:path'
import type { AuthenticatedMobileSocket } from '../runtime/rpc/mobile/mobile-socket-transport'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'

type Binding = {
  path: string
  profileId: string
  offer?: string
  deviceId?: string
  failed?: boolean
  rpc: OrcaRuntimeRpcServer
}
let binding: Binding | null = null
export function boundMygoDeviceId(): string | null {
  return binding?.deviceId ?? null
}

export function mygoPairingFailed(): boolean {
  return binding?.failed === true
}
const connections = new Map<AuthenticatedMobileSocket, DeviceRegistry>()
const pendingSockets = new Map<AuthenticatedMobileSocket, DeviceRegistry>()

function flushPendingMygoSockets(): void {
  if (!binding || pendingSockets.size === 0) {
    return
  }
  const queued = [...pendingSockets.entries()]
  pendingSockets.clear()
  for (const [socket, registry] of queued) {
    if (socket.ws.readyState === 1) {
      trackMygoSocket(socket, registry)
    }
  }
}

export function bindMygoProfile(
  root: string,
  profileId: string,
  rpc: OrcaRuntimeRpcServer,
  offer?: string
): void {
  const path = join(root, 'desktop-device.json')
  if (offer) {
    try {
      if (
        existsSync(path) ||
        !writeDurableSecureJsonFile(path, { profileId, pendingOffer: offer })
      ) {
        throw new Error('Cannot reserve a new desktop pairing')
      }
    } catch (error) {
      rpc.revokeRuntimeAccess(offer)
      throw error
    }
    binding = { path, profileId, offer, rpc }
    flushPendingMygoSockets()
    return
  }
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  if (saved.profileId !== profileId) {
    throw new Error('Mygorca device profile mismatch')
  }
  if (typeof saved.pendingOffer === 'string' && saved.pendingOffer) {
    binding = { path, profileId, offer: saved.pendingOffer, failed: true, rpc }
    revokeCredential(binding)
    return
  }
  if (typeof saved.deviceId !== 'string' || !saved.deviceId) {
    throw new Error('Mygorca device binding invalid')
  }
  binding = { path, profileId, deviceId: saved.deviceId, rpc }
  flushPendingMygoSockets()
}

function revokeCredential({ rpc, deviceId, offer }: Binding): void {
  const registry = rpc.getDeviceRegistry()
  const id = deviceId ?? offer
  const devices = registry?.listDevices({ fresh: true })
  if (!id || !devices || !registry?.isReadable()) {
    throw new Error('Local device registry unavailable')
  }
  const entry = devices.find((device) => device.deviceId === id)
  if (
    entry &&
    ((deviceId ? entry.credentialKind !== 'device-key' : entry.credentialKind === 'device-key') ||
      entry.scope !== 'runtime' ||
      entry.ephemeral ||
      entry.parentDeviceId ||
      entry.delegatedBrowser ||
      !rpc.revokeRuntimeAccess(id))
  ) {
    throw new Error('Local pairing could not be revoked')
  }
}

// Only the native Host menu can replace a lost key. Never take a device ID from the page.
export function revokeMygoBinding(profileId: string, rpc: OrcaRuntimeRpcServer): void {
  if (!binding || binding.profileId !== profileId || binding.rpc !== rpc) {
    throw new Error('Missing local pairing')
  }
  const { path } = binding
  revokeCredential(binding)
  unlinkSync(path)
  binding = null
  checkRelayOwner()
}

export function trackMygoSocket(
  socket: AuthenticatedMobileSocket,
  registry: DeviceRegistry
): false | void {
  if (
    !socket.transcriptHashB64 ||
    socket.transport.transport !== 'direct' ||
    socket.transport.sourceClass !== 'loopback' ||
    !socket.transport.hasUpgradeOrigin
  ) {
    return
  }
  if (!binding) {
    if (socket.ws.readyState === 1 && !pendingSockets.has(socket)) {
      pendingSockets.set(socket, registry)
      socket.ws.once('close', () => pendingSockets.delete(socket))
    }
    return
  }
  const entry = registry.resolveAuthenticatedPrincipal(socket.device)
  if (
    !entry ||
    entry.scope !== 'runtime' ||
    entry.credentialKind !== 'device-key' ||
    entry.ephemeral ||
    entry.delegatedBrowser ||
    entry.parentDeviceId
  ) {
    return
  }
  if (binding.offer && entry.forkedFrom === binding.offer) {
    try {
      if (
        binding.failed ||
        !writeDurableSecureJsonFile(binding.path, {
          profileId: binding.profileId,
          deviceId: entry.deviceId
        })
      ) {
        throw new Error('Desktop binding unavailable')
      }
    } catch {
      binding.failed = true
      socket.ws.close(1011, 'Local pairing failed. Use Host > Repair Local Pairing.')
      try {
        revokeCredential(binding)
      } catch {
        console.error('[mygorca] Incomplete pairing requires local revocation')
      }
      return false
    }
    binding.deviceId = entry.deviceId
    delete binding.offer
  }
  if (binding.deviceId !== entry.deviceId) {
    return
  }
  connections.set(socket, registry)
  socket.ws.once('close', () => {
    connections.delete(socket)
    checkRelayOwner()
  })
}

export function isVerifiedMygoSocket(socket: AuthenticatedMobileSocket): boolean {
  return (
    socket.ws.readyState === 1 &&
    socket.device.deviceId === binding?.deviceId &&
    !!connections.get(socket)?.resolveAuthenticatedPrincipal(socket.device)
  )
}

export function verifiedMygoDeviceId(): string | null {
  for (const socket of connections.keys()) {
    if (isVerifiedMygoSocket(socket)) {
      return socket.device.deviceId
    }
  }
  return null
}

export function mygoSocketVerifier(
  socket: AuthenticatedMobileSocket | undefined
): ((deviceId: string) => boolean) | undefined {
  if (!socket?.device || socket.device.deviceId !== boundMygoDeviceId()) {
    return undefined
  }
  return (deviceId) => socket.device.deviceId === deviceId && isVerifiedMygoSocket(socket)
}

// A bound MyGo identity must prove its own socket even without a browser Origin.
export function isDesktopConnection(
  deviceId: string,
  browser: boolean | undefined,
  verify: ((deviceId: string) => boolean) | undefined
): boolean {
  return verify ? verify(deviceId) : !browser && deviceId !== boundMygoDeviceId()
}
