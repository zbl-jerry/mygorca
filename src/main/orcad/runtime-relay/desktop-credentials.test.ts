import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runtimeRelayEndpoint } from '../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { createOrcadSecretStore } from '../credentials/orcad-secret-store'
import { readCredentials, saveCredentials, type RecordEntry } from './desktop-credentials'

it('keeps the sealed pending credential readable after a rejected active or retiring Relay install', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-binding-'))
  const path = join(dir, 'relay.json')
  const store = createOrcadSecretStore()
  try {
    await store.prepare({
      keyDir: dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    setSecretStore(store)
    const relay = { cellUrl: 'https://relay.example.org', relayHostId: 'abcdefghijklmnop' }
    const host: RecordEntry = {
      id: 'mygorca-test',
      name: 'test',
      forwards: [
        {
          id: '70be5071-015f-445f-ab00-560a43366966',
          environmentId: 'mygorca-test',
          remoteHost: '127.0.0.1',
          remotePort: 3000,
          localPort: 41001,
          fingerprint: 'a'.repeat(32),
          pairedDeviceId: '294ea7d0-d52c-4cbe-b822-069f0ac80125'
        }
      ],
      connection: {
        endpoint: runtimeRelayEndpoint({
          ...relay,
          directorUrl: relay.cellUrl,
          inviteToken: 'a'.repeat(43),
          inviteExpiresAt: 12345,
          v: 1,
          e2eeFraming: 2,
          assignmentEpoch: 0
        }),
        pairedDeviceId: '294ea7d0-d52c-4cbe-b822-069f0ac80125',
        hostPublicKeyB64: 'key',
        credential: { kind: 'token', deviceToken: 'device-token' }
      },
      entry: { pendingResume: { token: 'pending', hash: 'hash', reqId: 'req' } }
    }
    const previous = { key: 'owner', hosts: [host], retiring: [] }
    saveCredentials(path, previous)
    expect(() => readCredentials(path, 'other-profile')).toThrow('Cannot open')
    expect(() =>
      saveCredentials(path, {
        ...previous,
        hosts: [{ ...host, forwards: [{ ...host.forwards![0]!, localPort: 0 }] }]
      })
    ).toThrow()
    expect(readCredentials(path, 'owner')).toEqual(previous)
    for (const change of [
      { cellUrl: 'https://other.example.org' },
      { cellUrl: 'https://relay.example.org:8443' },
      { relayHostId: 'ponmlkjihgfedcba' }
    ]) {
      const resume = { token: 'pending', hash: 'hash', version: 1, relay: { ...relay, ...change } }
      const next = { ...host, entry: { resume } }
      for (const key of ['hosts', 'retiring']) {
        expect(() =>
          saveCredentials(path, { key: 'owner', hosts: [], retiring: [], [key]: [next] })
        ).toThrow('Invalid Relay binding')
        expect(readCredentials(path, 'owner')).toEqual(previous)
      }
    }
  } finally {
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  }
})
