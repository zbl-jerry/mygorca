import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DesktopPushService } from './desktop-push-service'
import { livePushTargets } from './push-dispatcher'
import type { PushGatewayClient } from './push-gateway-client'
import { PushUnregisterOutbox } from './push-unregister-outbox'
import { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { loadOrCreateE2EEKeypair } from '../rpc/server/pairing/e2ee-keypair'

const NOW = Date.UTC(2026, 0, 1)
let dir: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  dir = mkdtempSync(join(tmpdir(), 'orca-linked-push-anchor-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

function createService(registry: DeviceRegistry, gatewayUrl = 'https://push.example.invalid') {
  const outbox = new PushUnregisterOutbox(dir)
  const keypair = loadOrCreateE2EEKeypair(dir)
  const deletedIds: string[] = []
  let seq = 0
  const client = {
    registerDevice: vi.fn<PushGatewayClient['registerDevice']>(async () => ({
      ok: true,
      registrationId: `reg-${++seq}`
    })),
    deleteDevice: vi.fn(async (registrationId: string) => {
      deletedIds.push(registrationId)
      return true
    }),
    send: async () => ({ ok: true, results: [{ registrationId: 'reg-1', status: 'queued' }] }),
    currentClockSkewMs: vi.fn(async () => null)
  }
  const service = DesktopPushService.create({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the push service dependencies exercised here.
    runtime: {
      setMobilePushRegistrar: vi.fn(),
      onNotificationDispatched: vi.fn(() => () => {}),
      onClientEvent: vi.fn(() => () => {}),
      listSessions: vi.fn(() => []),
      getNotificationUnreadCount: vi.fn(() => 0)
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only keypair, registry and outbox accessors.
    runtimeRpc: {
      getE2EEKeypair: () => keypair,
      getDeviceRegistry: () => registry,
      getPushUnregisterOutbox: () => outbox
    } as never,
    gatewayUrl,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake gateway client for register/delete.
    client: client as unknown as PushGatewayClient,
    scheduleRetry: vi.fn()
  })
  return { service: service!, deletedIds, client }
}

const pushInput = (deviceId: string, token = 'ExponentPushToken[phone-1]') => ({
  deviceId,
  platform: 'ios' as const,
  token,
  filter: { onlyWhenDesktopAway: false, sound: true }
})

describe('linked push registration cleanup across device-key migration', () => {
  it('unregisters the bearer anchor when a migrated fork opts out before re-registering', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    const registered = await service.register(pushInput(legacy.deviceId))
    expect(registered).toEqual({ registered: true, registrationId: 'reg-1' })

    const fork = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone'
    )

    // Disabling push on the migrated fork cleans up the anchor registration and leaves no live targets.
    expect(await service.unregister(fork.deviceId)).toEqual({ unregistered: true })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration).toBeUndefined()
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })

  it('retires the anchor registration when a migrated fork re-registers the same push token', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    await service.register(pushInput(legacy.deviceId))
    const fork = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone'
    )

    const reRegistered = await service.register(pushInput(fork.deviceId))
    expect(reRegistered).toEqual({ registered: true, registrationId: 'reg-2' })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration).toBeUndefined()
    expect(livePushTargets(registry.listDevices(), NOW).map((t) => t.deviceId)).toEqual([
      fork.deviceId
    ])

    expect(await service.unregister(fork.deviceId)).toEqual({ unregistered: true })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1', 'reg-2'])
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })

  it('preserves the anchor registration on ephemeral opt-out and repeated opt-out from a distinct-token fork', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    await service.register(pushInput(legacy.deviceId, 'ExponentPushToken[phone-a]'))
    const ephemeral = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'Browser',
      { ephemeral: true }
    )
    expect(await service.unregister(ephemeral.deviceId)).toEqual({ unregistered: false })
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration?.registrationId).toBe('reg-1')

    const forkB = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone B'
    )
    await service.register(pushInput(forkB.deviceId, 'ExponentPushToken[phone-b]'))
    expect(await service.unregister(forkB.deviceId)).toEqual({ unregistered: true })
    // Repeating opt-out on forkB must still preserve phone A's registration on the shared anchor.
    expect(await service.unregister(forkB.deviceId)).toEqual({ unregistered: false })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-2'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration?.registrationId).toBe('reg-1')
  })
})

it('keeps notifications and durable deletes at their issuing gateway across restarts', async () => {
  const registry = new DeviceRegistry(dir)
  const { deviceId } = registry.addDevice('Phone', 'mobile')
  const a = createService(registry)
  expect(await a.service.register(pushInput(deviceId))).toEqual({
    registered: true,
    registrationId: 'reg-1'
  })
  a.service.stop()

  const b = createService(new DeviceRegistry(dir), 'https://second.invalid')
  expect(await b.service.test(deviceId)).toEqual({ accepted: false, reason: 'not_registered' })
  expect(await b.service.register(pushInput(deviceId))).toEqual({
    registered: true,
    registrationId: 'reg-1'
  })
  await b.service.flushUnregisterOutbox()
  expect(b.deletedIds).toEqual([])
  await b.service.unregister(deviceId)
  await b.service.flushUnregisterOutbox()
  expect(b.deletedIds).toEqual(['reg-1'])
  b.service.stop()

  const restored = createService(new DeviceRegistry(dir))
  await restored.service.flushUnregisterOutbox()
  expect(restored.deletedIds).toEqual(['reg-1'])
  expect(new PushUnregisterOutbox(dir).pending()).toEqual([])
})

it('preserves the original registration when a replacement gateway refuses the phone', async () => {
  const registry = new DeviceRegistry(dir)
  const { deviceId } = registry.addDevice('Phone', 'mobile')
  const a = createService(registry)
  expect((await a.service.register(pushInput(deviceId))).registered).toBe(true)
  a.service.stop()
  const b = createService(new DeviceRegistry(dir), 'https://second.invalid')
  b.client.registerDevice.mockResolvedValueOnce({ ok: false, reason: 'rejected' })
  expect(await b.service.register(pushInput(deviceId))).toEqual({
    registered: false,
    reason: 'gateway_rejected'
  })
  b.service.stop()
  const restored = createService(new DeviceRegistry(dir))
  await restored.service.flushUnregisterOutbox()
  expect(restored.deletedIds).toEqual([])
  expect(await restored.service.test(deviceId)).toEqual({ accepted: true })
})

it('retires the same phone across migration even when the fork uses another gateway', async () => {
  const registry = new DeviceRegistry(dir)
  const legacy = registry.addDevice('Phone', 'mobile')
  registry.updateLastSeen(legacy.deviceId)
  const a = createService(registry)
  expect((await a.service.register(pushInput(legacy.deviceId))).registered).toBe(true)
  const fork = registry.forkDeviceKey(
    legacy.deviceId,
    Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
    'Phone'
  )
  a.service.stop()
  const b = createService(new DeviceRegistry(dir), 'https://second.invalid')
  expect((await b.service.register(pushInput(fork.deviceId))).registered).toBe(true)
  await b.service.unregister(fork.deviceId)
  await b.service.flushUnregisterOutbox()
  expect(b.deletedIds).toEqual(['reg-1'])
  b.service.stop()
  const restored = createService(new DeviceRegistry(dir))
  await restored.service.flushUnregisterOutbox()
  expect(restored.deletedIds).toEqual(['reg-1'])
  expect(await restored.service.test(legacy.deviceId)).toEqual({
    accepted: false,
    reason: 'not_registered'
  })
})

it('keeps an attached registration when switching gateways is interrupted after queuing its delete', async () => {
  const registry = new DeviceRegistry(dir)
  const { deviceId } = registry.addDevice('Phone', 'mobile')
  const a = createService(registry)
  expect((await a.service.register(pushInput(deviceId))).registered).toBe(true)
  a.service.stop()
  new PushUnregisterOutbox(dir).enqueue({
    deviceId,
    registrationId: 'reg-1',
    gatewayOrigin: 'https://push.example.invalid'
  })
  const restored = createService(new DeviceRegistry(dir))
  restored.client.registerDevice.mockResolvedValueOnce({ ok: false, reason: 'rejected' })
  expect((await restored.service.register(pushInput(deviceId))).registered).toBe(false)
  await restored.service.flushUnregisterOutbox()
  expect(restored.deletedIds).toEqual([])
  expect(await restored.service.test(deviceId)).toEqual({ accepted: true })
  await restored.service.unregister(deviceId)
  await restored.service.flushUnregisterOutbox()
  expect(restored.deletedIds).toEqual(['reg-1'])
})
