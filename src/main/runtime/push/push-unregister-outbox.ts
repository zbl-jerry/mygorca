// Persist gateway token deletion across unpairing, disabled notifications and outages; follow relay-revoke-outbox durability.
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { PushGatewayClient } from './push-gateway-client'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  isUnreadableError,
  writeSecureJsonFile
} from '../../../shared/secure-storage/secure-file'

export type PushUnregisterOutboxItem = {
  reqId: string
  gatewayOrigin?: string
  registrationId: string
  deviceId: string
}

// Older binaries drain every entry against their current gateway. Keep scoped deletes separate.
const OUTBOX_FILENAME = 'mobile-push-gateway-deletes.json'

function isItem(value: unknown): value is PushUnregisterOutboxItem {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as Partial<PushUnregisterOutboxItem>
  return (
    typeof item.reqId === 'string' &&
    (item.gatewayOrigin === undefined || typeof item.gatewayOrigin === 'string') &&
    typeof item.registrationId === 'string' &&
    item.registrationId.length > 0 &&
    typeof item.deviceId === 'string'
  )
}

export class PushUnregisterOutbox {
  private readonly path: string
  private onQueued: (() => void) | null = null
  private outboxUnreadable = false
  private items: PushUnregisterOutboxItem[]

  constructor(userDataPath: string) {
    this.path = join(userDataPath, OUTBOX_FILENAME)
    this.items = this.load()
  }

  setOnQueued(callback: (() => void) | null): void {
    this.onQueued = callback
  }

  enqueue(entry: Omit<PushUnregisterOutboxItem, 'reqId'>): PushUnregisterOutboxItem {
    const existing = this.items.find(
      (item) =>
        item.registrationId === entry.registrationId && item.gatewayOrigin === entry.gatewayOrigin
    )
    if (existing) {
      return existing
    }
    const item = { ...entry, reqId: randomUUID() }
    const next = [...this.items, item]
    this.save(next)
    this.items = next
    this.onQueued?.()
    return item
  }

  isUnreadable(): boolean {
    return this.outboxUnreadable
  }

  pending(): readonly PushUnregisterOutboxItem[] {
    return this.items
  }

  remove(reqId: string): void {
    const next = this.items.filter((item) => item.reqId !== reqId)
    if (next.length === this.items.length) {
      return
    }
    this.save(next)
    this.items = next
  }

  private load(): PushUnregisterOutboxItem[] {
    if (!existsSync(this.path)) {
      return []
    }
    try {
      hardenExistingSecureFile(this.path)
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
      return Array.isArray(parsed) ? parsed.filter(isItem) : []
    } catch (error) {
      this.outboxUnreadable = isUnreadableError(error)
      return []
    }
  }

  private save(items: readonly PushUnregisterOutboxItem[]): void {
    if (this.outboxUnreadable) {
      throw new Error('Cannot overwrite unreadable push unregister outbox')
    }
    writeSecureJsonFile(this.path, items)
  }
}

const OUTBOX_RETRY_BASE_MS = 30_000
const OUTBOX_RETRY_MAX_MS = 10 * 60_000

type GatewayDeleteOptions = {
  outbox: PushUnregisterOutbox
  gatewayOrigin: string
  registry: Pick<DeviceRegistry, 'getDevice'>
  client: Pick<PushGatewayClient, 'deleteDevice'>
  deviceOperations: Map<string, Promise<void>>
  stopped: () => boolean
  scheduleRetry?: (run: () => void, delayMs: number) => void
}

/** Only the selected gateway may drain its own registrations. Never dial a persisted URL. */
export class GatewayPushDeletes {
  private flushLoop: Promise<void> | null = null
  private flushRequested = false
  private retryArmed = false
  private retryDelayMs = OUTBOX_RETRY_BASE_MS
  private readonly options: GatewayDeleteOptions

  constructor(options: GatewayDeleteOptions) {
    this.options = options
  }

  /** A stable gateway ID must not inherit a delete from an earlier registration. */
  async beforeRegistration(deviceId: string): Promise<boolean> {
    for (const item of this.pendingDeletes()) {
      if (item.deviceId === deviceId && !(await this.deleteQueued(item))) {
        this.scheduleFlushRetry()
        return false
      }
    }
    return true
  }

  async flush(): Promise<void> {
    this.flushRequested = true
    // Coalesce enqueue and local removal in the same turn before starting network retries.
    this.flushLoop ??= Promise.resolve().then(() => this.runFlushLoop())
    await this.flushLoop
  }

  private async runFlushLoop(): Promise<void> {
    try {
      while (this.flushRequested && !this.options.stopped()) {
        // Cleared before the pass, so a delete queued mid-drain earns another one.
        this.flushRequested = false
        if (await this.drainPending()) {
          this.scheduleFlushRetry()
        } else {
          this.retryDelayMs = OUTBOX_RETRY_BASE_MS
        }
      }
    } finally {
      // Clear ownership before the runner settles, so a late request starts a new drain.
      this.flushLoop = null
    }
  }

  private pendingDeletes() {
    return this.options.outbox
      .pending()
      .filter((item) => item.gatewayOrigin === this.options.gatewayOrigin)
  }

  /** Returns true when the pass left behind an item the gateway may still accept. */
  private async drainPending(): Promise<boolean> {
    let retryable = false
    // Every enqueue requests a flush; the outer loop owns work added during this pass.
    for (const item of this.pendingDeletes()) {
      try {
        const deleted = await runKeyedSerializedOperation(
          this.options.deviceOperations,
          item.deviceId,
          () => this.deleteQueued(item)
        )
        if (!deleted) {
          retryable = true
        }
      } catch (error) {
        // One bad delete must not strand the rest of the queue.
        console.warn('[push] Failed to drain the push unregister outbox:', error)
        retryable = true
      }
    }
    return retryable
  }

  private async deleteQueued(item: PushUnregisterOutboxItem): Promise<boolean> {
    if (this.options.stopped()) {
      return false
    }
    if (!this.options.outbox.pending().includes(item)) {
      return true
    }
    // Interrupted local removal leaves an attached registration. Cancel its stale delete.
    const current = this.options.registry.getDevice(item.deviceId)?.pushRegistration
    if (
      current?.gatewayOrigin === this.options.gatewayOrigin &&
      current.registrationId === item.registrationId
    ) {
      this.options.outbox.remove(item.reqId)
      return true
    }
    const deleted = await this.options.client.deleteDevice(item.registrationId)
    if (!deleted) {
      return false
    }
    this.options.outbox.remove(item.reqId)
    return true
  }

  private scheduleFlushRetry(): void {
    if (this.retryArmed || this.options.stopped()) {
      return
    }
    this.retryArmed = true
    const delayMs = this.retryDelayMs
    this.retryDelayMs = Math.min(delayMs * 2, OUTBOX_RETRY_MAX_MS)
    const retry = () => {
      this.retryArmed = false
      void this.flush()
    }
    if (this.options.scheduleRetry) {
      this.options.scheduleRetry(retry, delayMs)
    } else {
      setTimeout(retry, delayMs).unref?.()
    }
  }
}
