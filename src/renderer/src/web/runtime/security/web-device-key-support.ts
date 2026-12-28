import { hasMygo } from '../../preload-api/mygo'
import { detectWebDeviceKeySupport, type WebDeviceKeySupport } from './web-device-key'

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
  // Test persistence on the actual pairing key: each extra CryptoKey read can prompt in WKWebView.
  if (hasMygo() && support !== 'persistent') {
    throw new Error('Mygorca requires a secure context, WebCrypto and persistent IndexedDB')
  }
  detected = support
  return support
}

// null until probed: callers then keep today's behaviour (a stored token, legacy auth).
export function readWebDeviceKeySupport(): WebDeviceKeySupport | null {
  return detected
}
