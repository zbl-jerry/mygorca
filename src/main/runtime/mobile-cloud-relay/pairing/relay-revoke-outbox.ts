import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  writeSecureJsonFile
} from '../../../../shared/secure-storage/secure-file'

export type RelayDeviceBinding = {
  relayDirectorUrl?: string
  relayHostId: string
  relayDeviceId: string
  ownerIdentityKey: string
  inviteExpiresAt?: number
}

export type RelayRevokeOutboxItem = RelayDeviceBinding & {
  reqId: string
  createdAt: number
}

const OUTBOX_FILENAME = 'mobile-relay-revoke-outbox.json'

function isItem(value: unknown): value is RelayRevokeOutboxItem {
  if (!value || typeof value !== 'object') {
    return false
  }
  const item = value as Partial<RelayRevokeOutboxItem>
  return (
    (item.relayDirectorUrl === undefined || typeof item.relayDirectorUrl === 'string') &&
    typeof item.reqId === 'string' &&
    typeof item.relayHostId === 'string' &&
    typeof item.relayDeviceId === 'string' &&
    typeof item.ownerIdentityKey === 'string' &&
    (item.inviteExpiresAt === undefined ||
      (typeof item.inviteExpiresAt === 'number' && Number.isFinite(item.inviteExpiresAt))) &&
    typeof item.createdAt === 'number' &&
    Number.isFinite(item.createdAt)
  )
}

export class RelayRevokeOutbox {
  private readonly path: string
  private items: RelayRevokeOutboxItem[]
  /** Unreadable disk state must never be treated as an empty outbox. */
  private outboxUnreadable = false

  constructor(userDataPath: string) {
    this.path = join(userDataPath, OUTBOX_FILENAME)
    this.items = this.load()
  }

  enqueue(binding: RelayDeviceBinding): RelayRevokeOutboxItem {
    const existing = this.items.find(
      (item) =>
        item.relayDirectorUrl === binding.relayDirectorUrl &&
        item.relayHostId === binding.relayHostId &&
        item.relayDeviceId === binding.relayDeviceId &&
        item.ownerIdentityKey === binding.ownerIdentityKey
    )
    if (existing) {
      this.assertIntact()
      return existing
    }
    const item = { ...binding, reqId: randomUUID(), createdAt: Date.now() }
    const next = [...this.items, item]
    this.save(next)
    this.items = next
    return item
  }

  hasUnscopedBindings(): boolean {
    this.assertIntact()
    return this.items.some((item) => !item.relayDirectorUrl)
  }

  bindUnscopedTo(relayDirectorUrl: string): void {
    const next = this.items.map((item) =>
      item.relayDirectorUrl ? item : { ...item, relayDirectorUrl }
    )
    this.save(next)
    this.items = next
  }

  pendingFor(
    ownerIdentityKey: string,
    relayHostId: string,
    relayDirectorUrl?: string
  ): readonly RelayRevokeOutboxItem[] {
    return this.items.filter(
      (item) =>
        item.ownerIdentityKey === ownerIdentityKey &&
        item.relayHostId === relayHostId &&
        (!relayDirectorUrl || !item.relayDirectorUrl || item.relayDirectorUrl === relayDirectorUrl)
    )
  }

  remove(reqId: string): void {
    const next = this.items.filter((item) => item.reqId !== reqId)
    if (next.length === this.items.length) {
      return
    }
    this.save(next)
    this.items = next
  }

  private load(): RelayRevokeOutboxItem[] {
    try {
      const stat = lstatSync(this.path, { throwIfNoEntry: false })
      if (!stat) {
        return []
      }
      if (!stat.isFile()) {
        throw new Error('Expected a regular relay revoke outbox file')
      }
      hardenExistingSecureFile(this.path)
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
      if (!Array.isArray(parsed) || !parsed.every(isItem)) {
        throw new Error('Invalid relay revoke outbox')
      }
      return parsed
    } catch {
      // A partial queue could overwrite revocations still owed to the previous director.
      this.outboxUnreadable = true
      return []
    }
  }

  assertIntact(): void {
    const current = this.load()
    if (this.outboxUnreadable || JSON.stringify(current) !== JSON.stringify(this.items)) {
      throw new Error('Refusing to overwrite an unreadable or changed relay revoke outbox.')
    }
  }

  private save(items: RelayRevokeOutboxItem[]): void {
    this.assertIntact()
    writeSecureJsonFile(this.path, items)
  }
}
