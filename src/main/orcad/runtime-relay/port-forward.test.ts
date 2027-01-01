import { once } from 'node:events'
import { createServer } from 'node:net'
import { expect, it, vi } from 'vitest'
import { active, pending } from './forward-registry'
import { manageForward, restoreForwards } from './port-forward'
import {
  suspendRuntimeRelay,
  resumeRuntimeRelay,
  closeRuntimeRelays,
  openRuntimeRelay,
  savedForwards,
  relayConnection
} from './desktop-hosts'
import type { RecordEntry } from './desktop-credentials'

vi.mock('../../browser/network/tunnels/remote-browser-socks-client-owner', () => ({
  assertSocksClientOwnerLookup: async () => {},
  createSocksClientAdmission: () => () => {},
  holdSocksClientOwnerLookup: () => () => {}
}))
const host: RecordEntry = {
  id: 'mygorca-server',
  name: 'server',
  entry: {},
  connection: {
    hostPublicKeyB64: 'original',
    pairedDeviceId: '294ea7d0-d52c-4cbe-b822-069f0ac80125',
    endpoint: '',
    credential: { kind: 'token', deviceToken: 'token' }
  }
}
let disconnect: () => void
let saved = structuredClone(host)
let pairedDeviceId = host.connection.pairedDeviceId
vi.mock('../mygo-device', () => ({ verifiedMygoDeviceId: () => 'desktop' }))
vi.mock('../../claude/orcad-served-profile', () => ({ orcadServedProfileId: () => 'profile' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getOrcaProfileDirectory: () => 'test'
}))
vi.mock('../../orca-profiles/cloud-session/profile-cloud-session-server', () => ({
  cloudSessionServerKey: () => 'server'
}))
vi.mock('../../orca-profiles/cloud-session/profile-cloud-session-sealing', () => ({
  sealedStorageRefusal: () => false
}))
vi.mock('../../runtime/mobile-cloud-relay/authentication/runtime-relay-policy', () => ({
  RUNTIME_RELAY_CAPABILITY: 'selfHosted.runtimeRelay.v1',
  runtimeRelayAccount: () => ({
    profileId: 'profile',
    owner: 'owner',
    config: { relayDirectorUrl: 'https://relay.example.org' }
  })
}))
vi.mock('./desktop-credentials', () => ({
  directoryKey: () => 'key',
  readCredentials: () => ({ hosts: [structuredClone(saved)] }),
  saveCredentials: (_path: string, snapshot: { hosts: RecordEntry[] }) => {
    saved = structuredClone(snapshot.hosts[0]!)
  },
  connectDesktopRelay: () => ({
    close: () => {},
    isReady: () => true,
    request: async () => ({
      ok: true,
      result: {
        pairedDeviceId,
        capabilities: ['selfHosted.runtimeRelay.v1', 'network.portForward.v1']
      }
    }),
    subscribe: async (
      _method: string,
      _params: unknown,
      _timeout: number,
      callbacks: { onClose: () => void; onResponse: (value: unknown) => void }
    ) => {
      disconnect = callbacks.onClose
      callbacks.onResponse({
        ok: true,
        result: {
          type: 'ready',
          tunnelGeneration: 1,
          capabilities: ['network.browserTunnel.window.v2']
        }
      })
      return { close: () => {}, sendBinary: () => true }
    }
  })
}))

it('releases the approved port on tunnel loss and only restores that port under the same pairing', async () => {
  const blocker = createServer()
  try {
    await manageForward(
      'desktop',
      'relay.forward',
      JSON.stringify({ environmentId: host.id, remotePort: 3000 })
    )
    const connection = relayConnection('desktop', host.id)
    const forwards = savedForwards('desktop', host.id)
    const current = { ...host, connection, forwards }
    const intent = forwards[0]!
    const { id, localPort } = intent
    expect(localPort).toBeGreaterThan(0)
    disconnect()
    expect(active.size).toBe(0)
    blocker.listen(localPort, '127.0.0.1')
    await once(blocker, 'listening')
    pending.clear()
    restoreForwards('desktop', current)
    await vi.waitFor(() => expect(pending.has(id)).toBe(true))
    expect(active.size).toBe(0)
    blocker.close()
    await once(blocker, 'close')
    for (const change of [
      { fingerprint: 'b'.repeat(32) },
      { pairedDeviceId: 'e4be7057-f3cd-4977-bf94-4546a00d0536' }
    ]) {
      pending.clear()
      const original = { ...intent }
      Object.assign(intent, change)
      restoreForwards('desktop', current)
      await vi.waitFor(() => expect(pending.has(id)).toBe(true))
      expect(active.size).toBe(0)
      Object.assign(intent, original)
    }
    restoreForwards('desktop', current)
    await vi.waitFor(() => expect(active.get(id)?.entry.localPort).toBe(localPort))
    suspendRuntimeRelay('desktop', host.id)
    expect(active.size).toBe(0)
    expect(pending.size).toBe(0)
    closeRuntimeRelays()
    await expect(openRuntimeRelay('desktop', host.id)).rejects.toThrow('manually disconnected')
    pairedDeviceId = 'other'
    await expect(resumeRuntimeRelay('desktop', host.id)).rejects.toThrow('pairing')
    expect(saved.suspended).toBe(true)
    pairedDeviceId = host.connection.pairedDeviceId
    await resumeRuntimeRelay('desktop', host.id)
    await vi.waitFor(() => expect(active.get(id)?.entry.localPort).toBe(localPort))
    disconnect()
    restoreForwards('desktop', {
      ...host,
      connection: relayConnection('desktop', host.id),
      forwards: savedForwards('desktop', host.id)
    })
    suspendRuntimeRelay('desktop', host.id)
    await resumeRuntimeRelay('desktop', host.id)
    await vi.waitFor(() => expect(active.get(id)?.entry.localPort).toBe(localPort))
    expect(pending.size).toBe(0)
    expect(await manageForward('desktop', 'relay.stopForward', id)).toBe(true)
    expect(saved.forwards).toEqual([])
    expect(active.size).toBe(0)
  } finally {
    blocker.close()
    closeRuntimeRelays()
  }
})
