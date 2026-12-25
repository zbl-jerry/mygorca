import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { normalizeProxyUrl } from '../../shared/network/network-proxy'
import { describeHostProxy, validBypass } from '../network/host-proxy-status'
import { isSelfHostedEndpoint } from '../../shared/network/cloud-service-url'
import { resolveEnvProxyForUrl } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { fetchWithNodeEnvProxy } from '../network/node-env-proxy-fetch'
import {
  executionHostProxy,
  executionHostRequestProxy,
  ProxySettingsError
} from '../network/execution-host-proxy'
import type { Store } from '../persistence/loading-store/store'
import type { NetworkProxySettings } from '../../shared/network/network-proxy'

function manualProxy(input: string) {
  const [address, bypass = '', ...extra] = input.trim().split(/\r?\n/)
  const rules = bypass ? bypass.split(',').map((rule) => rule.trim()) : []
  if (
    extra.length ||
    address.length > 2048 ||
    !/^https?:\/\/(?:[^\s@/?#\\]+@)?[^\s@/?#\\%]+\/?$/i.test(address) ||
    bypass.length > 4096 ||
    !rules.every(validBypass)
  ) {
    throw new Error('Invalid manual proxy settings')
  }
  const url = URL.parse(address)
  const normalized = normalizeProxyUrl(address)
  if (!url || url.port === '0' || !normalized.ok || normalized.value.length > 2048) {
    throw new Error('Invalid proxy address')
  }
  if (url.username || url.password) {
    try {
      decodeURIComponent(url.username)
      decodeURIComponent(url.password)
    } catch {
      throw new Error('Invalid proxy credentials. Use URL encoding.')
    }
    const secrets = getSecretStore()
    const sealing = secrets.describeSealing?.()
    if (!secrets.isEncryptionAvailable() || !sealing || sealing.kind === 'none') {
      throw new Error('Host secret storage is unavailable. Cannot save proxy credentials.')
    }
  }
  const settings = {
    hostProxyMode: 'manual' as const,
    httpProxyUrl: normalized.value,
    httpProxyBypassRules: rules.join(',')
  }
  executionHostProxy(settings)
  return settings
}

export function previewManualProxy(input: string): string {
  return describeHostProxy(manualProxy(input))
}

export function previewProxyTarget(input: string): string {
  const url =
    input.length <= 2048 &&
    /^https?:\/\/(?:[a-z0-9_.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?\/?$/i.test(input)
      ? URL.parse(input)
      : null
  if (
    !url ||
    url.port === '0' ||
    url.hostname.includes('..') ||
    url.hostname.startsWith('.') ||
    !isSelfHostedEndpoint(`https://${url.host}`)
  ) {
    throw new Error('Enter an HTTP or HTTPS origin without credentials, path, query or fragment.')
  }
  return url.origin
}

async function testProxyTarget(settings: NetworkProxySettings, input: string): Promise<string> {
  const origin = previewProxyTarget(input)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)
  const signal = AbortSignal.timeout(5000)
  let route = 'Route unavailable'
  try {
    const env = local ? {} : executionHostRequestProxy(settings)(new URL(origin))
    const proxy = resolveEnvProxyForUrl(origin, env)
    route = proxy ? `Proxy: ${proxy.proxyUrl.origin}` : 'Direct'
    const response = await fetchWithNodeEnvProxy(
      origin,
      { method: 'HEAD', redirect: 'manual', credentials: 'omit', signal },
      env
    )
    await response.body?.cancel()
    return `${origin}\n${route}\nHTTP ${response.status}${response.status === 407 ? ': Proxy authentication required.' : ''}`
  } catch (error) {
    const reason =
      error instanceof ProxySettingsError
        ? error.message
        : signal.aborted
          ? 'Connection timed out.'
          : error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED'
            ? 'Connection refused. Check that the proxy or target is running.'
            : error instanceof Error && /\b407\b/.test(error.message)
              ? 'HTTP 407: Proxy authentication required.'
              : 'Connection failed. Check the address, proxy and TLS settings.'
    return `${origin}\n${route}\n${reason}`
  }
}

export function previewMygoProxy(store: Store, mode: string): string {
  if (mode !== 'system' && mode !== 'disabled' && mode !== 'manual') {
    throw new Error('Invalid proxy mode')
  }
  return describeHostProxy({ ...store.getSettings(), hostProxyMode: mode })
}

export async function manageMygoProxy(store: Store, op: string, arg: string) {
  if (op === 'settings.proxyTest') {
    return testProxyTarget(store.getSettings(), arg)
  }
  if (op === 'settings.proxyStatus') {
    return describeHostProxy(store.getSettings())
  }
  if (op === 'settings.proxyManual') {
    const updates = manualProxy(arg)
    await store.updateSettingsAndFlush(updates, { notifyListeners: true })
    return 'manual'
  }
  if (op !== 'settings.proxy' || (arg !== 'system' && arg !== 'disabled' && arg !== 'manual')) {
    throw new Error('Invalid proxy mode')
  }
  let rejected = false
  await store.updateSettingsAndFlush(
    { hostProxyMode: arg },
    {
      notifyListeners: true,
      shouldUpdate(current) {
        if (arg === 'manual') {
          try {
            executionHostProxy({ ...current, hostProxyMode: arg })
          } catch {
            // Throwing inside the durable mutation closes the entire profile writer.
            rejected = true
            return false
          }
        }
        return true
      }
    }
  )
  if (rejected) {
    throw new Error('Configure a valid manual HTTP or HTTPS proxy first')
  }
  return arg
}
