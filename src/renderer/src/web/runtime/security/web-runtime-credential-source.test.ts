import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createMemoryWebDeviceKeyStore,
  webDeviceKeyId,
  type WebDeviceKeyStore
} from './web-device-key-store'
import {
  createWebRuntimeCredentialSource,
  withWebRuntimeAuthPlan,
  type WebRuntimeCredentialSource
} from './web-runtime-credential-source'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node's webcrypto implements the SubtleCrypto surface the key helpers call.
const subtle = webcrypto.subtle as unknown as SubtleCrypto

function sourceFor(args: {
  store: WebDeviceKeyStore
  deviceToken: string
  pairingRevision: number
  legacyMygoKey?: boolean
  forgetPairing?: () => void
}) {
  return createWebRuntimeCredentialSource({
    environment: {
      environmentId: 'env-1',
      hostPublicKeyB64: 'host-key',
      deviceToken: args.deviceToken,
      pairingRevision: args.pairingRevision,
      legacyMygoKey: args.legacyMygoKey,
      storage: 'persisted'
    },
    support: 'persistent',
    store: args.store,
    subtle,
    forgetStoredToken: vi.fn(),
    forgetPairing: args.forgetPairing ?? vi.fn()
  })
}

async function migrateOnce(store: WebDeviceKeyStore, pairingRevision: number): Promise<void> {
  const source = sourceFor({ store, deviceToken: 'old-code', pairingRevision })
  const plan = await source.nextPlan(true)
  if (plan.kind !== 'migrate') {
    throw new Error(`expected a migration plan, got ${plan.kind}`)
  }
  await source.migrated(plan, 'keyed-1')
}

async function openWith(
  source: WebRuntimeCredentialSource,
  allowMigration = true
): Promise<string> {
  return new Promise((resolve) =>
    withWebRuntimeAuthPlan(
      source,
      allowMigration,
      (plan) => resolve(plan.kind),
      () => resolve('retry-later'),
      (error) => resolve(error.reason)
    )
  )
}

describe('a migrated pairing whose code is already forgotten', () => {
  const pairing = { deviceToken: 'migrated:keyed-1', pairingRevision: 1 }

  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())

  it('is refused without opening a socket once its key is gone', async () => {
    const store = createMemoryWebDeviceKeyStore()
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-revoked')
  })

  it('keeps signing in while its key is stored', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-key')
  })

  it('retries when the key store cannot be read, since the key may still exist', async () => {
    const store = {
      ...createMemoryWebDeviceKeyStore(),
      get: () => Promise.reject(new Error('IndexedDB open failed'))
    }
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('retry-later')
  })
})

describe('MyGo local device credentials', () => {
  const pairing = { deviceToken: 'migrated:keyed-1', pairingRevision: 1 }

  beforeEach(() => {
    const desktop = { mygo: {} }
    vi.stubGlobal('window', Object.assign(desktop, { top: desktop }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shares the authorized signer across startup, simultaneous sockets and reconnects', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const source = sourceFor({ store, ...pairing })
    const [startup, primary, helper] = await Promise.all([
      source.nextPlan(false),
      source.nextPlan(true),
      source.nextPlan(false)
    ])
    if (startup.kind !== 'device-key') {
      throw new Error('Expected the saved device key')
    }
    expect(primary).toBe(startup)
    expect(helper).toBe(startup)
    expect(await source.nextPlan(true)).toBe(startup)
    expect(await startup.key.sign(new Uint8Array([1]))).toHaveLength(64)
  })

  it('does not retry denied access or discard the pairing until the user reopens the page', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const denied = {
      ...store,
      get: async () => {
        throw new Error('Access denied')
      }
    }
    const source = sourceFor({ store: denied, ...pairing })
    expect(await openWith(source)).toBe('device-key-unavailable')
    Object.assign(denied, store)
    expect(await openWith(source)).toBe('device-key-unavailable')
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-key')
  })

  it('refuses registration if the new non-extractable key cannot be read back', async () => {
    const store = createMemoryWebDeviceKeyStore()
    const broken = { ...store, get: async () => undefined }
    const source = sourceFor({ store: broken, deviceToken: 'invitation', pairingRevision: 1 })
    expect(await openWith(source)).toBe('device-key-unavailable')
  })

  it('retires a migrated signer on revocation, but not for a different device', async () => {
    const store = createMemoryWebDeviceKeyStore()
    const source = sourceFor({ store, deviceToken: 'invitation', pairingRevision: 1 })
    expect(await openWith(source, false)).toBe('retry-later')
    const plan = await source.nextPlan(true)
    if (plan.kind !== 'migrate') {
      throw new Error('Expected a device-key registration')
    }
    await source.migrated(plan, 'keyed-1')
    const active = await source.nextPlan(false)
    if (active.kind !== 'device-key') {
      throw new Error('Expected an active device key')
    }
    expect(active.key).toBe(plan.key)
    expect(await source.deviceRevoked('other')).toBe(false)
    expect(await openWith(source)).toBe('device-key')
    expect(await source.deviceRevoked('keyed-1')).toBe(true)
    await expect(active.key.sign(new Uint8Array())).rejects.toMatchObject({
      reason: 'device-revoked'
    })
    expect(await openWith(source)).toBe('device-revoked')
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-revoked')
  })

  it('does not revoke a replacement pairing even if it has the same device ID', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const old = sourceFor({ store, ...pairing })
    expect(await openWith(old)).toBe('device-key')
    await migrateOnce(store, 2)
    expect(await old.deviceRevoked('keyed-1')).toBe(true)
    expect(await openWith(old)).toBe('device-revoked')
    const current = sourceFor({ store, ...pairing, pairingRevision: 2 })
    expect(await openWith(current)).toBe('device-key')
  })

  it('resumes legacy keys but can repair a pairing without unlocking the old record', async () => {
    const store = createMemoryWebDeviceKeyStore()
    const oldId = webDeviceKeyId('host-key', 'env-1')
    await migrateOnce(store, 1)
    const saved = await store.get(webDeviceKeyId('host-key', 'env-1', 1))
    if (!saved) {
      throw new Error('Expected the stored key')
    }
    await store.put({ ...saved, id: oldId, pairingRevision: undefined })
    expect(await openWith(sourceFor({ store, ...pairing, legacyMygoKey: true }))).toBe('device-key')
    const locked: WebDeviceKeyStore = {
      ...store,
      get: async (id) => {
        if (id === oldId) {
          throw new Error('Legacy key is locked')
        }
        return store.get(id)
      },
      update: async (id, change) => {
        if (id === oldId) {
          throw new Error('Legacy key is locked')
        }
        return store.update(id, change)
      }
    }
    await migrateOnce(locked, 2)
    expect(await openWith(sourceFor({ store: locked, ...pairing, pairingRevision: 2 }))).toBe(
      'device-key'
    )
  })

  it('reuses pending authorization on disconnect and joins an in-flight registration commit', async () => {
    const store = createMemoryWebDeviceKeyStore()
    const source = sourceFor({ store, deviceToken: 'invitation', pairingRevision: 1 })
    const pending = await source.nextPlan(true)
    if (pending.kind !== 'migrate') {
      throw new Error('Expected a pending key')
    }
    source.migrationUnavailable('interrupted')
    expect(await source.nextPlan(true)).toBe(pending)
    const commit = source.migrated(pending, 'paired')
    const reconnect = source.nextPlan(true)
    await Promise.all([commit, source.migrated(pending, 'paired')])
    expect(await reconnect).toMatchObject({ kind: 'device-key', deviceId: 'paired' })
    expect(await source.nextPlan(false)).toBe(await reconnect)
  })

  it('forgets a confirmed revocation even when the underlying key cannot be removed', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    let paired = true
    const source = sourceFor({
      store: {
        ...store,
        remove: async () => {
          throw new Error('Storage unavailable')
        }
      },
      ...pairing,
      forgetPairing: () => {
        paired = false
      }
    })
    expect(await openWith(source)).toBe('device-key')
    expect(await source.deviceRevoked('keyed-1')).toBe(true)
    expect(paired).toBe(false)
    expect(await openWith(source)).toBe('device-revoked')
  })

  it('cannot resurrect a signer if the local pairing changes during an outstanding load', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const source = sourceFor({ store, ...pairing })
    const loading = openWith(source)
    source.invalidate?.()
    expect(await loading).toBe('device-revoked')
    expect(await openWith(source)).toBe('device-revoked')
  })
})
