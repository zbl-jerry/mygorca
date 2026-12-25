import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { hasMygo } from '../../preload-api/mygo'
import { createIndexedDbWebDeviceKeyStore } from './web-device-key-store'
import {
  getOrCreatePendingWebDeviceKey,
  webDeviceSigningKey,
  detectWebDeviceKeySupport,
  type WebDeviceKeySupport
} from './web-device-key'

let detected: WebDeviceKeySupport | null = null

/** Probes once at startup; the web entry awaits it before deciding where a pairing is stored. */
export async function initWebDeviceKeySupport(): Promise<WebDeviceKeySupport> {
  if (detected) {
    return detected
  }
  const support = await detectWebDeviceKeySupport({
    isSecureContext: window.isSecureContext,
    crypto: window.crypto,
    indexedDB: window.indexedDB
  })
  if (hasMygo()) {
    if (support !== 'persistent') {
      throw new Error('Mygorca requires a secure context, WebCrypto and persistent IndexedDB')
    }
    // WKWebView may expose IndexedDB but reject storage of non-extractable CryptoKeys.
    const store = createIndexedDbWebDeviceKeyStore(window.indexedDB)
    const id = `probe:${createNonSecureContextUuid()}`
    const subtle = window.crypto.subtle
    const key = await getOrCreatePendingWebDeviceKey(store, subtle, id)
    try {
      const saved = await store.get(id)
      if (!saved || saved.publicKeyB64 !== key.publicKeyB64 || saved.privateKey.extractable) {
        throw new Error('Device key storage failed')
      }
      await webDeviceSigningKey(subtle, saved).sign(new Uint8Array())
    } finally {
      await store.remove(id)
    }
  }
  detected = support
  return support
}

// null until probed: callers then keep today's behaviour (a stored token, legacy auth).
export function readWebDeviceKeySupport(): WebDeviceKeySupport | null {
  return detected
}
