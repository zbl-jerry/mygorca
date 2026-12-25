// Push authenticates with host keys, independent of cloud sign-in; retain gateway registrations and durable cleanup for accountless hosts too.
import type {
  MobilePushTestResult,
  MobilePushRegisterInput,
  MobilePushRegisterResult
} from '../../../shared/notifications/mobile-push-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { PushDispatcher, type PushCoverageRequest } from './push-dispatcher'
import { PushBadgeSync } from './push-badge-sync'
import type { ExecutionHostPushCoverage } from './push-burst-slots'
import { mobilePushTokenDigest } from './push-token-digest'
import {
  storeDevicePushRegistration,
  unregisterDevicePushRegistration,
  unregisterLinkedPushAnchor
} from './linked-push-anchor'
import { sendMobilePushTestNotification } from './push-test-result'
import { PushGatewayClient } from './push-gateway-client'
import { PushRegisterThrottle } from './push-register-throttle'
import {
  readMobilePushDeliveryMode,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import { GatewayPushDeletes, type PushUnregisterOutbox } from './push-unregister-outbox'

// A replacement service must wait for the previous gateway's in-flight operations on the same phone.
const operationsByRegistry = new WeakMap<DeviceRegistry, Map<string, Promise<void>>>()
type DesktopPushServiceOptions = {
  runtime: OrcaRuntimeService
  runtimeRpc: OrcaRuntimeRpcServer
  gatewayUrl: string
  /** Inject a gateway client for tests. */
  client?: PushGatewayClient
  /** Inject outbox backoff scheduling for tests. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  /** Inject the per-device registration bucket for tests. */
  registerThrottle?: PushRegisterThrottle
  /** Asks a mirrored session's execution host which of this host's phones it pushes itself. */
  coverage?: ExecutionHostPushCoverage
}

export class DesktopPushService {
  private readonly runtime: OrcaRuntimeService
  private readonly registry: DeviceRegistry
  private readonly outbox: PushUnregisterOutbox
  private readonly client: PushGatewayClient
  private readonly dispatcher: PushDispatcher
  private readonly badgeSync: PushBadgeSync
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly registerThrottle: PushRegisterThrottle
  private readonly deletes: GatewayPushDeletes
  private unsubscribe: (() => void) | null = null
  private stopped = false
  private readonly deviceOperations: Map<string, Promise<void>>
  private readonly gatewayOrigin: string

  private constructor(
    options: DesktopPushServiceOptions,
    registry: DeviceRegistry,
    client: PushGatewayClient
  ) {
    this.runtime = options.runtime
    this.registry = registry
    this.deviceOperations = operationsByRegistry.get(registry) ?? new Map<string, Promise<void>>()
    operationsByRegistry.set(registry, this.deviceOperations)
    this.gatewayOrigin = new URL(options.gatewayUrl).origin
    const targets = {
      listDevices: () =>
        registry
          .listDevices()
          .filter((device) => device.pushRegistration?.gatewayOrigin === this.gatewayOrigin),
      setPushRegistration: registry.setPushRegistration.bind(registry)
    }
    this.client = client
    this.outbox = options.runtimeRpc.getPushUnregisterOutbox()
    this.deliveryMode = readMobilePushDeliveryMode()
    this.badgeSync = new PushBadgeSync({ client, registry: targets, runtime: options.runtime })
    this.dispatcher = new PushDispatcher({
      client,
      registry: targets,
      deliveryMode: this.deliveryMode,
      coverage: options.coverage,
      onRegistrationsDropped: () => this.badgeSync.noteRegistrationsChanged()
    })
    this.registerThrottle = options.registerThrottle ?? new PushRegisterThrottle()
    this.deletes = new GatewayPushDeletes({
      outbox: this.outbox,
      gatewayOrigin: this.gatewayOrigin,
      registry,
      client,
      deviceOperations: this.deviceOperations,
      stopped: () => this.stopped,
      scheduleRetry: options.scheduleRetry
    })
  }

  /** Returns null when the mobile runtime never came up, so there is nothing to push for. */
  static create(options: DesktopPushServiceOptions): DesktopPushService | null {
    const keypair = options.runtimeRpc.getE2EEKeypair()
    const registry = options.runtimeRpc.getDeviceRegistry()
    if (!options.gatewayUrl || !keypair || !registry) {
      return null
    }
    const client =
      options.client ?? new PushGatewayClient({ gatewayUrl: options.gatewayUrl, keypair })
    return new DesktopPushService(options, registry, client)
  }

  start(): void {
    this.stopped = false
    this.dispatcher.start()
    this.runtime.setMobilePushRegistrar(this)
    this.unsubscribe = this.runtime.onNotificationDispatched((event) => {
      this.dispatcher.enqueue(event)
    })
    if (this.deliveryMode !== 'disabled') {
      this.badgeSync.start()
    }
    // Unpairing queues a delete without going through this service; drain on that too.
    this.outbox.setOnQueued(() => {
      void this.flushUnregisterOutbox()
    })
    // Deletes queued while the gateway was unreachable — including across restarts.
    void this.flushUnregisterOutbox()
  }

  stop(): void {
    this.stopped = true
    this.dispatcher.stop()
    this.unsubscribe?.()
    this.unsubscribe = null
    this.badgeSync.stop()
    this.outbox.setOnQueued(null)
    this.runtime.setMobilePushRegistrar(null)
  }

  test(deviceId: string): Promise<MobilePushTestResult> {
    const device = this.registry.getDevice(deviceId)
    return sendMobilePushTestNotification({
      client: this.client,
      registration:
        device?.pushRegistration?.gatewayOrigin === this.gatewayOrigin
          ? device.pushRegistration
          : undefined,
      isMobile: device?.scope === 'mobile',
      active: !this.stopped && this.deliveryMode !== 'disabled'
    })
  }

  async register(input: MobilePushRegisterInput): Promise<MobilePushRegisterResult> {
    if (this.deliveryMode === 'disabled') {
      return { registered: false, reason: 'gateway_rejected' }
    }
    if (this.registry.getDevice(input.deviceId)?.scope !== 'mobile') {
      return { registered: false, reason: 'not_mobile' }
    }
    // Only registration needs a bucket; unregister is a lookup or one delete per successful register.
    if (!this.registerThrottle.allow(input.deviceId)) {
      return { registered: false, reason: 'throttled' }
    }
    const result = await runKeyedSerializedOperation(this.deviceOperations, input.deviceId, () =>
      this.registerAfterCleanup(input)
    )
    if (result.registered && !this.stopped) {
      await this.cleanLinkedAnchor(
        input.deviceId,
        mobilePushTokenDigest(input),
        'same-token'
      ).catch((error: unknown) =>
        console.warn('[push] Failed to clean up superseded anchor push registration:', error)
      )
    }
    return result
  }

  private async registerAfterCleanup(
    input: MobilePushRegisterInput
  ): Promise<MobilePushRegisterResult> {
    if (this.stopped) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    if (this.outbox.isUnreadable()) {
      return { registered: false, reason: 'registration_storage_failed' }
    }
    if (!(await this.deletes.beforeRegistration(input.deviceId))) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    if (this.registry.getDevice(input.deviceId)?.scope !== 'mobile') {
      return { registered: false, reason: 'not_mobile' }
    }
    if (this.stopped) {
      return { registered: false, reason: 'gateway_unreachable' }
    }
    const previous = this.registry.getDevice(input.deviceId)?.pushRegistration
    const result = await this.client.registerDevice(input)
    if (!result.ok) {
      return {
        registered: false,
        reason: result.reason === 'unreachable' ? 'gateway_unreachable' : 'gateway_rejected'
      }
    }
    const failure = this.stopped
      ? 'gateway_unreachable'
      : storeDevicePushRegistration(
          this.registry,
          this.outbox,
          input,
          result.registrationId,
          this.gatewayOrigin
        )
    if (failure) {
      // Gateway accepted an unstorable token; durably queue deletion rather than leak it.
      this.outbox.enqueue({
        registrationId: result.registrationId,
        gatewayOrigin: this.gatewayOrigin,
        deviceId: input.deviceId
      })
    }
    void this.flushUnregisterOutbox()
    if (!failure) {
      this.badgeSync.noteRegistered(
        result.registrationId,
        input,
        previous?.gatewayOrigin === this.gatewayOrigin ? previous : undefined
      )
    }
    return failure
      ? { registered: false, reason: failure }
      : { registered: true, registrationId: result.registrationId }
  }

  coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return this.dispatcher.coveredTokenDigests(request)
  }

  async unregister(deviceId: string): Promise<{ unregistered: boolean }> {
    const onFlush = () => void this.flushUnregisterOutbox()
    const primary = await runKeyedSerializedOperation(this.deviceOperations, deviceId, async () =>
      unregisterDevicePushRegistration({
        registry: this.registry,
        outbox: this.outbox,
        deviceId,
        onFlush
      })
    )
    const anchorUnregistered = await this.cleanLinkedAnchor(
      deviceId,
      primary.tokenDigest,
      'opt-out'
    )
    return { unregistered: primary.unregistered || anchorUnregistered }
  }

  private cleanLinkedAnchor(
    deviceId: string,
    forkTokenDigest: string | undefined,
    mode: 'same-token' | 'opt-out'
  ): Promise<boolean> {
    return unregisterLinkedPushAnchor({
      deviceOperations: this.deviceOperations,
      registry: this.registry,
      outbox: this.outbox,
      deviceId,
      forkTokenDigest,
      mode,
      onFlush: () => void this.flushUnregisterOutbox()
    })
  }

  /** Joining an in-flight drain still waits for the item this call queued. */
  async flushUnregisterOutbox(): Promise<void> {
    if (this.stopped) {
      return
    }
    // Badges reach only a phone's newest row, so a removed row hands them to another one.
    this.badgeSync.request()
    await this.deletes.flush()
  }
}
