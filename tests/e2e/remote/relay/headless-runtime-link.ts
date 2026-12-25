import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { Agent } from 'undici'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { readSealedFrame } from '../../../../src/shared/remote-runtime/remote-runtime-sealed-frame'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../src/shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { parseRuntimeRelayInvite } from '../../../../src/main/runtime/rpc/server/pairing/runtime-relay-invite'
import { pairedRuntimeConnectionFromOffer } from '../../../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeRelayEndpoint } from '../../../../src/shared/remote-runtime/pairing/runtime-relay-endpoint'
import { RemoteRuntimeSharedControlConnection } from '../../../../src/shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  relayRuntimeChannelOpener,
  runtimeRelayLinkEntry
} from '../../../../src/shared/remote-runtime/control/remote-runtime-relay-authenticated-channel'
import type { RuntimeStatus } from '../../../../src/shared/remote-runtime/session-graph/runtime-session-contracts'

export async function checkRuntimeLink(code: string, director: string, cert: Buffer) {
  const offer = parseRuntimeRelayInvite(code, director)
  assert.throws(() => parseRuntimeRelayInvite(code, 'https://wrong.invalid'))
  for (const invalid of [
    { ...offer, scope: 'mobile' },
    { ...offer, relay: { ...offer.relay, inviteExpiresAt: Date.now() - 1 } },
    { ...offer, relay: { ...offer.relay, relayHostId: 'wrong-host-key00' } },
    { ...offer, relay: { ...offer.relay, cellUrl: 'https://wrong.invalid' } }
  ]) {
    const forged = `mygorca-runtime-relay-v1:${Buffer.from(JSON.stringify(invalid)).toString('base64url')}`
    assert.throws(() => parseRuntimeRelayInvite(forged, director))
  }
  const connection = pairedRuntimeConnectionFromOffer({
    ...offer,
    endpoint: runtimeRelayEndpoint(offer.relay)
  })
  let entry = runtimeRelayLinkEntry(connection)!
  let persistedPending = false
  const open = () =>
    new RemoteRuntimeSharedControlConnection(connection, {
      binaryChannels: true,
      appHeartbeat: {},
      openChannel: (clientCapabilities) =>
        relayRuntimeChannelOpener(connection, {
          platform: {
            ...NODE_RELAY_CLIENT_PLATFORM,
            createSocket(url, events, headers) {
              assert.equal(new URL(url).origin, director.replace('https:', 'wss:'))
              const ws = new WebSocket(url, { ca: cert, headers })
              ws.on('open', events.onOpen)
              ws.on('message', (data, binary) => events.onMessage(readSealedFrame(data, binary)))
              ws.on('error', events.onError)
              ws.on('close', (status, reason) => events.onClose(status, reason.toString()))
              return ws
            }
          },
          async resolveRelay(args) {
            const dispatcher = new Agent({ connect: { ca: cert } })
            try {
              return await resolveRelayEndpoint({
                ...args,
                fetchImpl(url, init) {
                  assert.equal(new URL(url).origin, director)
                  const options = { ...init, redirect: 'error' as const, dispatcher }
                  return fetch(url, options)
                }
              })
            } finally {
              await dispatcher.close()
            }
          },
          clientCapabilities,
          randomBytes: (length) => new Uint8Array(randomBytes(length)),
          newId: randomUUID,
          store: {
            entry: () => entry,
            save: (next) => {
              if (next.pendingResume) {
                persistedPending = true
              }
              if (next.resume) {
                assert(persistedPending)
              }
              entry = structuredClone(next)
            }
          }
        })
    })
  for (const attempt of ['invite', 'resume']) {
    const link = open()
    try {
      const response = await link.request<RuntimeStatus>('status.get', {}, 15000)
      assert(response.ok)
      assert(response.result.capabilities?.includes('selfHosted.runtimeRelay.v1'))
      assert.equal(response.result.pairedDeviceId, offer.pairedDeviceId)
      assert.equal((await link.request('pairing.listDevices', {}, 5000)).ok, false)
      const denied = await link.request('orcaAccount.signOut', {}, 5000)
      assert(!denied.ok && denied.error.code === 'forbidden')
      assert(entry.resume && !entry.pendingResume)
      console.log(`runtime E2EE v2 ${attempt} and pairing admin denial passed`)
    } finally {
      link.close()
    }
  }
  return async () => {
    const active = open()
    try {
      const retired = await active.request<{ retired: boolean }>(
        'pairing.provisionRelay',
        { retireSelf: true },
        15000
      )
      assert(retired.ok && retired.result.retired === true)
    } finally {
      active.close()
    }
    assert(entry.resume && !entry.pendingResume)
    const stale = open()
    try {
      await assert.rejects(stale.request('status.get', {}, 15000), (error: unknown) => {
        if (!(error instanceof Error) || !('code' in error)) {
          return false
        }
        return error.code === 'relay_credential_unavailable' || error.code === 'unauthorized'
      })
      console.log('Retired runtime resume credential explicitly rejected')
    } finally {
      stale.close()
    }
  }
}
