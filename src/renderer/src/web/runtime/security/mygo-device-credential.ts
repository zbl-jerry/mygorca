import { DEVICE_KEY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/pairing/device-key-capability'
import {
  createWebRuntimeUnauthorizedError,
  type WebRuntimeClientError
} from '../client/web-runtime-client-error'
import {
  getOrCreatePendingWebDeviceKey,
  webDeviceSigningKey,
  type WebDeviceSigningKey
} from './web-device-key'
import { webDeviceKeyId, type WebDeviceKeyRecord } from './web-device-key-store'
import type {
  WebRuntimeAuthPlan,
  WebRuntimeCredentialOptions,
  WebRuntimeCredentialSource
} from './web-runtime-credential-source'

/** Helper sockets cannot use a launch invitation or disable migration while the primary enrolls. */
export class AwaitingLocalDeviceKey extends Error {}

/** One WKWebView page and local pairing, never a bearer-token or ephemeral fallback. */
export function createMygoDeviceCredential(
  args: WebRuntimeCredentialOptions,
  migratedPrefix: string
): WebRuntimeCredentialSource {
  const { environment, store, subtle } = args
  const { pairingRevision, deviceToken } = environment
  const id = webDeviceKeyId(
    environment.hostPublicKeyB64,
    environment.environmentId,
    environment.legacyMygoKey ? undefined : pairingRevision
  )
  const savedDeviceId = deviceToken.startsWith(migratedPrefix)
    ? deviceToken.slice(migratedPrefix.length)
    : undefined
  let deviceId: string | undefined
  let revokedDeviceId: string | undefined
  let plan: Promise<WebRuntimeAuthPlan> | undefined
  let stopped: WebRuntimeClientError | undefined
  let activation: { deviceId: string; key: WebDeviceSigningKey; done: Promise<void> } | undefined

  function stop(reason: WebRuntimeClientError['reason']): WebRuntimeClientError {
    plan = undefined
    activation = undefined
    stopped ??= createWebRuntimeUnauthorizedError(reason)
    return stopped
  }

  function assertCurrent(): void {
    if (stopped) {
      throw stopped
    }
  }

  function signer(crypto: SubtleCrypto, record: WebDeviceKeyRecord): WebDeviceSigningKey {
    const { privateKey } = record
    if (
      record.id !== id ||
      privateKey.extractable !== false ||
      privateKey.type !== 'private' ||
      privateKey.algorithm.name !== 'Ed25519'
    ) {
      throw stop('device-key-unavailable')
    }
    const key = webDeviceSigningKey(crypto, record)
    return {
      publicKeyB64: key.publicKeyB64,
      sign: async (message) => {
        assertCurrent()
        const signature = await key.sign(message).catch(() => {
          throw stop('device-key-unavailable')
        })
        assertCurrent()
        return signature
      }
    }
  }

  async function load(crypto: SubtleCrypto): Promise<WebRuntimeAuthPlan> {
    let record = await store.get(id)
    assertCurrent()
    if (savedDeviceId !== undefined) {
      if (
        !record ||
        record.state !== 'active' ||
        !savedDeviceId ||
        record.deviceId !== savedDeviceId ||
        (record.pairingRevision !== undefined && record.pairingRevision !== pairingRevision)
      ) {
        throw stop('device-revoked')
      }
      deviceId = savedDeviceId
      return { kind: 'device-key', deviceId, key: signer(crypto, record) }
    }
    if (!record) {
      const pending = await getOrCreatePendingWebDeviceKey(store, crypto, id, pairingRevision)
      assertCurrent()
      // Verify the actual persisted key before registration, not a disposable startup probe.
      record = await store.get(id)
      assertCurrent()
      if (!record || record.publicKeyB64 !== pending.publicKeyB64) {
        throw stop('device-key-unavailable')
      }
    }
    if (record.pairingRevision !== pairingRevision) {
      throw stop('device-revoked')
    }
    const key = signer(crypto, record)
    if (record.state === 'active' && record.deviceId) {
      deviceId = record.deviceId
      args.forgetStoredToken(deviceId)
      return { kind: 'device-key', deviceId, key }
    }
    if (record.state !== 'pending') {
      throw stop('device-key-unavailable')
    }
    await key.sign(new Uint8Array())
    assertCurrent()
    return {
      kind: 'migrate',
      deviceToken,
      key,
      ephemeral: false,
      requiredCapabilities: [DEVICE_KEY_RUNTIME_CAPABILITY]
    }
  }

  async function activate(key: WebDeviceSigningKey, registeredId: string): Promise<void> {
    const active = await store.update(id, (record) => {
      assertCurrent()
      if (
        record.pairingRevision !== pairingRevision ||
        record.publicKeyB64 !== key.publicKeyB64 ||
        (record.state === 'active' && record.deviceId !== registeredId)
      ) {
        throw stop('device-key-unavailable')
      }
      return record.state === 'active'
        ? record
        : { ...record, state: 'active', deviceId: registeredId }
    })
    assertCurrent()
    if (!active) {
      throw stop('device-key-unavailable')
    }
    args.forgetStoredToken(registeredId)
    deviceId = registeredId
  }

  return {
    nextPlan: (allowMigration) => {
      assertCurrent()
      if (args.support !== 'persistent' || !subtle) {
        throw stop('device-key-unavailable')
      }
      if (savedDeviceId === undefined && !deviceId && !allowMigration && !activation) {
        throw new AwaitingLocalDeviceKey()
      }
      // Each IndexedDB read can ask Keychain to unwrap the same key. Share the in-flight read too.
      plan ??= load(subtle).catch(() => {
        throw stop('device-key-unavailable')
      })
      return plan
    },
    migrated: async (registration, registeredId) => {
      assertCurrent()
      if (!activation) {
        const key = registration.key
        const done = activate(key, registeredId).catch(() => {
          throw stop('device-key-unavailable')
        })
        activation = { deviceId: registeredId, key, done }
        // A socket may time out while Keychain is waiting for the user to authorize the commit.
        plan = done.then(() => {
          assertCurrent()
          return { kind: 'device-key', deviceId: registeredId, key }
        })
        await plan
        return
      }
      if (
        activation.deviceId !== registeredId ||
        activation.key.publicKeyB64 !== registration.key.publicKeyB64
      ) {
        throw stop('device-key-unavailable')
      }
      await activation.done
    },
    migrationUnavailable: (reason) => {
      if (deviceId === undefined && !activation && reason !== 'interrupted') {
        stop(reason === 'unsupported' ? 'device-downgraded' : 'unauthorized')
      }
    },
    invalidate: () => {
      stop('device-revoked')
    },
    deviceRevoked: async (revokedId) => {
      if (revokedDeviceId && revokedId === revokedDeviceId) {
        return true
      }
      if (stopped || !plan || revokedId !== deviceId) {
        return false
      }
      revokedDeviceId = revokedId
      stop('device-revoked')
      // The sealed verdict names this signer. Forget the pairing even if cleanup fails.
      try {
        args.forgetPairing()
      } catch {
        console.warn('[web] Revoked pairing cleanup failed.')
      }
      try {
        await store.remove(id)
      } catch {
        console.warn('[web] Revoked device key cleanup failed.')
      }
      return true
    }
  }
}
