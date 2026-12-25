import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../network/network-proxy-settings-source'
import { readSystemProxy } from '../network/execution-host-proxy'

export function previewProxyKey(settings = readNetworkProxySettings()): string {
  const url = settings?.httpProxyUrl ?? ''
  const mode =
    process.env.ORCA_SELF_HOSTED === '1'
      ? (settings?.hostProxyMode ?? (url.trim() ? 'manual' : 'system'))
      : undefined
  const inherited = mode === 'system' ? PROXY_ENVIRONMENT_KEYS.map((key) => process.env[key]) : null
  // Keep credentials out of the cache key.
  return createHash('sha256')
    .update(JSON.stringify([mode, url, settings?.httpProxyBypassRules ?? '', inherited]))
    .digest('hex')
}

// Track system fallback only when a hop actually needs it, including redirects and embedded images.
export class PreviewProxyGuard {
  private snapshot?: ReturnType<typeof readSystemProxy>
  private stale = false
  private lookup = readSystemProxy

  constructor(private readonly key: string) {}

  observe(settings: NetworkProxySettings | null): void {
    this.stale ||= this.key !== previewProxyKey(settings)
  }

  read = (): ReturnType<typeof readSystemProxy> => {
    try {
      const current = this.lookup()
      if (this.snapshot && !isDeepStrictEqual(this.snapshot, current)) {
        this.stale = true
      }
      this.snapshot = current
      return current
    } catch (error) {
      this.stale = true
      throw error
    }
  }

  canReuse(previous: PreviewProxyGuard): boolean {
    if (previous.stale || !previous.snapshot) {
      return !previous.stale
    }
    try {
      const current = readSystemProxy()
      if (isDeepStrictEqual(previous.snapshot, current)) {
        return true
      }
      this.lookup = () => current
    } catch (error) {
      this.lookup = () => {
        throw error
      }
    }
    // Reuse the check for an immediate first hop, never for a queued image or a redirect.
    queueMicrotask(() => {
      this.lookup = readSystemProxy
    })
    return false
  }
}
