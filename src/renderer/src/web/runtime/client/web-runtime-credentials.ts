import { readWebDeviceKeySupport } from '../security/web-device-key-support'
import { hasMygo } from '../../preload-api/mygo'
import { createWebRuntimeUnauthorizedError } from './web-runtime-client-error'
import {
  createIndexedDbWebDeviceKeyStore,
  createMemoryWebDeviceKeyStore,
  webDeviceKeyId,
  type WebDeviceKeyStore
} from '../security/web-device-key-store'
import {
  createWebRuntimeCredentialSource,
  tokenOnlyCredentialSource,
  type WebRuntimeCredentialSource
} from '../security/web-runtime-credential-source'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

let keyStore: WebDeviceKeyStore | null = null
const sources = new Map<string, WebRuntimeCredentialSource>()

function preferredEndpoint(environment: StoredWebRuntimeEnvironment) {
  return (
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  )
}

function credentialId(
  environment: StoredWebRuntimeEnvironment,
  endpoint = preferredEndpoint(environment)
): string {
  return `${environment.id}\0${environment.pairingRevision ?? environment.createdAt}\0${endpoint?.publicKeyB64}`
}

/** MyGo has one local pairing. A token-to-placeholder update keeps its signer. */
export function retireOtherLocalCredentials(
  current?: StoredWebRuntimeEnvironment,
  replaced?: StoredWebRuntimeEnvironment | null
): void {
  const keep = current && credentialId(current)
  for (const [id, source] of sources) {
    if (id !== keep) {
      source.invalidate?.()
      sources.delete(id)
    }
  }
  // Only after a new pairing is durable. Deleting by ID does not deserialize the old CryptoKey.
  if (
    current?.mygoKeyByRevision &&
    replaced &&
    replaced.id === current.id &&
    (replaced.pairingRevision ?? replaced.createdAt) <
      (current.pairingRevision ?? current.createdAt)
  ) {
    const previous = preferredEndpoint(replaced)
    if (previous) {
      const oldId = webDeviceKeyId(
        previous.publicKeyB64,
        replaced.id,
        replaced.mygoKeyByRevision ? (replaced.pairingRevision ?? replaced.createdAt) : undefined
      )
      void keyStore
        ?.remove(oldId)
        .catch(() => console.warn('[web] Replaced device key cleanup failed.'))
    }
  }
}

/** Share credentials across primary/helper sockets; key by pairing revision so re-pair starts fresh. */
export function webRuntimeCredentialFor(
  environment: StoredWebRuntimeEnvironment,
  callbacks: {
    forgetStoredToken: (deviceId: string) => void
    forgetPairing: () => void
  }
): WebRuntimeCredentialSource {
  const endpoint = preferredEndpoint(environment)
  const cacheKey = credentialId(environment, endpoint)
  const existing = sources.get(cacheKey)
  if (existing) {
    return existing
  }
  if (!endpoint) {
    throw new Error('No runtime endpoint is stored for this web client.')
  }
  const support = readWebDeviceKeySupport()
  if (hasMygo() && (support !== 'persistent' || typeof indexedDB === 'undefined')) {
    throw createWebRuntimeUnauthorizedError('device-key-unavailable')
  }
  if (!support || support === 'token-insecure-origin') {
    // Why: plain http never holds a device key, so the token is its only way onto v2.
    return tokenOnlyCredentialSource(endpoint.deviceToken, {
      tryV2Token: support === 'token-insecure-origin'
    })
  }
  // Why persistent-only: session keys live in memory, so IndexedDB and its persist() prompt would guard nothing.
  keyStore ??=
    support === 'persistent' && typeof indexedDB !== 'undefined'
      ? createIndexedDbWebDeviceKeyStore(indexedDB)
      : createMemoryWebDeviceKeyStore()
  const source = createWebRuntimeCredentialSource({
    environment: {
      environmentId: environment.id,
      hostPublicKeyB64: endpoint.publicKeyB64,
      deviceToken: endpoint.deviceToken,
      pairingRevision: environment.pairingRevision ?? environment.createdAt,
      legacyMygoKey: !environment.mygoKeyByRevision,
      storage: environment.sessionOnly ? 'session' : 'persisted'
    },
    support,
    store: keyStore,
    subtle: typeof crypto === 'undefined' ? null : crypto.subtle,
    ...callbacks
  })
  sources.set(cacheKey, source)
  return source
}
