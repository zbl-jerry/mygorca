import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTreeSync } from '../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from '../../rpc/server/pairing/device-registry'
import { prepareRelayRevocations } from '../../rpc/server/pairing/relay-pairing-server-switch'
import { RelayRevokeOutbox } from './relay-revoke-outbox'

it('preserves the whole revocation queue and refuses a server switch if any entry is unreadable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-relay-revokes-'))
  try {
    const path = join(dir, 'mobile-relay-revoke-outbox.json')
    const binding = { relayHostId: 'host', relayDeviceId: 'phone', ownerIdentityKey: 'owner' }
    const pending = { ...binding, reqId: 'pending', createdAt: 1 }
    const registry = new DeviceRegistry(dir)
    for (const raw of ['[{', '{}', JSON.stringify([pending, { ...pending, reqId: null }])]) {
      writeFileSync(path, JSON.stringify([pending]))
      const running = new RelayRevokeOutbox(dir)
      writeFileSync(path, raw)
      for (const queue of [new RelayRevokeOutbox(dir), running]) {
        expect(() => prepareRelayRevocations(registry, queue, 'https://old.example')).toThrow()
        expect(() => queue.enqueue({ ...binding, relayDeviceId: 'other' })).toThrow()
      }
      expect(readFileSync(path, 'utf8')).toBe(raw)
    }
  } finally {
    removeTreeSync(dir)
  }
})
