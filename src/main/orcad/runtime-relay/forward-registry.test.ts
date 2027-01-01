import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bindMygoProfile, trackMygoSocket } from '../mygo-device'
import { active, forwardsChanged, subscribeForwards } from './forward-registry'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-transport'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

it('only publishes forward snapshots to the verified socket while its credential is valid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-events-'))
  const ws = Object.assign(new EventEmitter(), { readyState: 1 })
  const device = { deviceId: 'desktop', scope: 'runtime', credentialKind: 'device-key' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the fields the forward registry reads
  const socket = {
    ws,
    device,
    transcriptHashB64: 'proof',
    transport: { transport: 'direct', sourceClass: 'loopback', hasUpgradeOrigin: true }
  } as unknown as AuthenticatedMobileSocket
  let valid = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the principal resolver the socket verifier reads
  const registry = {
    resolveAuthenticatedPrincipal: () => (valid ? device : null)
  } as unknown as DeviceRegistry
  const messages: string[] = []
  const request = { method: 'mygo.forwards.subscribe', id: 'events', authToken: '' }
  const reply = (text: string) => messages.push(text)
  try {
    writeFileSync(
      join(dir, 'desktop-device.json'),
      JSON.stringify({ profileId: 'profile', deviceId: 'desktop' })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bindMygoProfile only persists the profile id and never calls the server
    bindMygoProfile(dir, 'profile', {} as OrcaRuntimeRpcServer)
    trackMygoSocket(socket, registry)
    subscribeForwards({ ...socket }, request, reply, 'local')
    expect(JSON.parse(messages.pop()!).error.code).toBe('forbidden')
    subscribeForwards(socket, request, reply, 'local')
    expect(JSON.parse(messages.pop()!).result.forwards).toEqual([])
    const entry = {
      id: 'id',
      connectionId: 'mygorca-test',
      remoteHost: 'localhost',
      remotePort: 3000,
      localPort: 41001
    }
    active.set('id', { device: 'desktop', entry, stop: () => {} })
    forwardsChanged()
    expect(JSON.parse(messages.pop()!).result.forwards).toEqual([entry])
    active.delete('id')
    forwardsChanged()
    expect(JSON.parse(messages.pop()!).result.forwards).toEqual([])
    valid = false
    forwardsChanged()
    expect(messages).toEqual([])
  } finally {
    ws.emit('close')
    active.clear()
    rmSync(dir, { recursive: true, force: true })
  }
})
