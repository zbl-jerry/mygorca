import {
  linkPreviewSize,
  type LinkPreviewRequest,
  type LinkPreviewResult
} from '../../shared/browser/link-preview'
import { MAX_TIMER_DELAY_MS } from '../../shared/concurrency/timer-delay'
import { unrefTimer } from '../../shared/timers/unref-timer'
import { REMOTE_RPC_MAX_CONTENT_BYTES } from '../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { withImageFetchSlot } from './link-preview-image-fetch-slots'
import { withPageFetchSlot } from './link-preview-fetch-slots'
import { fetchLinkPreviewResource, type LinkPreviewFetchContext } from './link-preview-page-fetch'
import { PreviewProxyGuard, previewProxyKey } from './link-preview-proxy-guard'
import { PAGE_METADATA_TIMEOUT_MS } from '../network/page-metadata/page-metadata-client'

const DEADLINE_MS = 5_000
// YouTube puts its og tags ~780 KB into the page.
const MAX_PAGE_BYTES = 1024 * 1024
const MAX_IMAGE_BYTES = 1024 * 1024
// A document image is as large as its base64 data URL can be in one reply to a phone.
const MAX_DOCUMENT_IMAGE_BYTES = Math.floor(((REMOTE_RPC_MAX_CONTENT_BYTES - 1024) * 3) / 4)
const MAX_FAVICON_BYTES = 64 * 1024
const PAGE_TTL_MS = 10 * 60_000
const UNAVAILABLE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 300
// Preview images are kept as data URLs; bound their total, not just their count.
const MAX_CACHE_BYTES = 20 * 1024 * 1024
const PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml'])
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])
const FAVICON_TYPES = new Set([
  ...IMAGE_TYPES,
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml'
])
// A Markdown document's own images: README badges are SVG, drawn in an <img> where script can't run.
const DOCUMENT_IMAGE_TYPES = new Set([...IMAGE_TYPES, 'image/svg+xml'])
const UNAVAILABLE: LinkPreviewResult = { kind: 'unavailable' }

type CacheEntry<T> = {
  proxyGuard: PreviewProxyGuard
  promise: Promise<T>
  expiresAt: number
  bytes: number
}
type Cache<T> = {
  entries: Map<string, CacheEntry<T>>
  bytes: number
  expiryTimer: ReturnType<typeof setTimeout> | null
  scheduledExpiryAt: number
}
const newCache = <T>(): Cache<T> => ({
  entries: new Map(),
  bytes: 0,
  expiryTimer: null,
  scheduledExpiryAt: Number.POSITIVE_INFINITY
})
// Document images get their own budget, so a README's badges never evict chat link previews.
const pageCache = newCache<LinkPreviewResult>()
const imageCache = newCache<string | null>()
let lastProxyKey: string | undefined

function clearExpiryTimer<T>(cache: Cache<T>): void {
  if (cache.expiryTimer !== null) {
    clearTimeout(cache.expiryTimer)
    cache.expiryTimer = null
  }
  cache.scheduledExpiryAt = Number.POSITIVE_INFINITY
}

function pruneExpired<T>(cache: Cache<T>, now = Date.now()): void {
  for (const [key, entry] of cache.entries) {
    if (entry.expiresAt <= now) {
      cache.bytes -= entry.bytes
      cache.entries.delete(key)
    }
  }
  if (cache.entries.size === 0) {
    cache.bytes = 0
    clearExpiryTimer(cache)
  }
}

function scheduleExpiry<T>(cache: Cache<T>): void {
  let nextExpiryAt = Number.POSITIVE_INFINITY
  for (const entry of cache.entries.values()) {
    if (entry.expiresAt < nextExpiryAt) {
      nextExpiryAt = entry.expiresAt
    }
  }
  if (!Number.isFinite(nextExpiryAt)) {
    clearExpiryTimer(cache)
    return
  }
  if (cache.expiryTimer !== null && cache.scheduledExpiryAt <= nextExpiryAt) {
    return
  }
  clearExpiryTimer(cache)
  cache.scheduledExpiryAt = nextExpiryAt
  cache.expiryTimer = setTimeout(
    () => {
      cache.expiryTimer = null
      cache.scheduledExpiryAt = Number.POSITIVE_INFINITY
      pruneExpired(cache)
      scheduleExpiry(cache)
    },
    Math.min(MAX_TIMER_DELAY_MS, Math.max(0, nextExpiryAt - Date.now()))
  )
  unrefTimer(cache.expiryTimer)
}

function clearCache<T>(cache: Cache<T>): void {
  clearExpiryTimer(cache)
  cache.entries.clear()
  cache.bytes = 0
}

function removeCacheEntry<T>(cache: Cache<T>, key: string): void {
  cache.bytes -= cache.entries.get(key)?.bytes ?? 0
  cache.entries.delete(key)
  if (cache.entries.size === 0) {
    cache.bytes = 0
    clearExpiryTimer(cache)
  }
}

function evictOldest<T>(cache: Cache<T>, keep: string): void {
  while (cache.entries.size > MAX_CACHE_ENTRIES || cache.bytes > MAX_CACHE_BYTES) {
    const oldest = cache.entries.keys().next().value
    if (oldest === undefined || oldest === keep) {
      return
    }
    removeCacheEntry(cache, oldest)
  }
}

/** One load per key while it is fresh. `size` is what a loaded value holds against the byte
 *  budget. Cache unavailable (null) briefly and skip retryable results (undefined). */
function cachedLoad<T>(
  cache: Cache<T>,
  key: string,
  load: (context: LinkPreviewFetchContext) => Promise<T>,
  size: (value: T) => number | null | undefined,
  unavailableTtlMs = UNAVAILABLE_TTL_MS
): Promise<T> {
  const started = performance.now()
  const proxyKey = previewProxyKey()
  if (lastProxyKey !== proxyKey) {
    lastProxyKey = proxyKey
    clearCache(pageCache)
    clearCache(imageCache)
  }
  const proxyGuard = new PreviewProxyGuard(proxyKey)
  const cached = cache.entries.get(key)
  if (cached && cached.expiresAt > Date.now() && proxyGuard.canReuse(cached.proxyGuard)) {
    return cached.promise
  }
  removeCacheEntry(cache, key)
  // The deadline covers validation and the wait for an image slot.
  const remaining = DEADLINE_MS - Math.ceil(performance.now() - started)
  const signal = remaining > 0 ? AbortSignal.timeout(remaining) : AbortSignal.abort()
  const entry: CacheEntry<T> = {
    proxyGuard,
    promise: load({ signal, proxyGuard }).then((value) => {
      const bytes = size(value)
      if (bytes === undefined) {
        if (cache.entries.get(key) === entry) {
          removeCacheEntry(cache, key)
        }
        return value
      }
      entry.expiresAt = Date.now() + (bytes === null ? unavailableTtlMs : PAGE_TTL_MS)
      if (cache.entries.get(key) === entry) {
        if (bytes !== null) {
          entry.bytes = bytes
          cache.bytes += entry.bytes
          // Re-insert as newest so the budget evicts older entries, not this one.
          cache.entries.delete(key)
          cache.entries.set(key, entry)
          evictOldest(cache, key)
        }
        scheduleExpiry(cache)
      }
      return value
    }),
    expiresAt: Number.POSITIVE_INFINITY,
    bytes: 0
  }
  cache.entries.set(key, entry)
  evictOldest(cache, key)
  return entry.promise
}

/** Never throws; blocked, failed and title-less pages are all `unavailable`. */
export function getLinkPreview(request: LinkPreviewRequest): Promise<LinkPreviewResult> {
  const key = cacheKey(request.url)
  if (!key) {
    return Promise.resolve(UNAVAILABLE)
  }
  return cachedLoad(
    pageCache,
    key,
    (context) => loadLinkPreview(key, context).catch(() => UNAVAILABLE),
    (result) => {
      if (result.retryable) {
        return undefined
      }
      return result.kind === 'page' ? linkPreviewSize(result.preview) : null
    }
  )
}

/** An image a Markdown document shows, for a phone whose shell has no network: fetched by the same
 *  guarded, cookie-free, bounded GET as preview images. Null when blocked, failed or not an image. */
export function getLinkPreviewImage(url: string): Promise<string | null> {
  const key = cacheKey(url)
  // https only, like the phone shell's own image policy: cleartext bytes could be swapped in transit.
  if (!key?.startsWith('https:')) {
    return Promise.resolve(null)
  }
  return cachedLoad(
    imageCache,
    key,
    (context) =>
      withImageFetchSlot(context.signal, () =>
        fetchImageDataUrl(key, DOCUMENT_IMAGE_TYPES, MAX_DOCUMENT_IMAGE_BYTES, context, true)
      ).catch(() => null),
    (dataUrl) => dataUrl?.length ?? null,
    // A failed image is not remembered, so the phone's Retry fetches it again.
    0
  )
}

function cacheKey(raw: string): string | null {
  try {
    const url = new URL(raw)
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

async function loadLinkPreview(
  url: string,
  context: LinkPreviewFetchContext
): Promise<LinkPreviewResult> {
  // A full wave of pages can still be parsing after its network deadline.
  const budget = DEADLINE_MS + PAGE_METADATA_TIMEOUT_MS
  const load = await withPageFetchSlot(AbortSignal.timeout(budget), async () => {
    const start = performance.now()
    const pageSignal = AbortSignal.timeout(DEADLINE_MS)
    const lateSignal = AbortSignal.timeout(budget)
    const page = await fetchLinkPreviewResource(url, {
      kind: 'page',
      mimeTypes: PAGE_TYPES,
      maxBytes: MAX_PAGE_BYTES,
      signal: pageSignal,
      proxyGuard: context.proxyGuard
    })
    // Only a late head can use the extra parse allowance for images.
    const late = performance.now() - start > DEADLINE_MS - PAGE_METADATA_TIMEOUT_MS
    return { page, signal: late ? lateSignal : pageSignal }
  })
  if (!load?.page?.metadata) {
    // Back off on a missing page. Slot and parser failures can retry immediately.
    return load?.page === null ? UNAVAILABLE : { kind: 'unavailable', retryable: true }
  }
  const metadata = load.page.metadata
  if (!metadata.title && !metadata.description) {
    return UNAVAILABLE
  }
  const { page, signal } = load
  const imageContext: LinkPreviewFetchContext = { signal, proxyGuard: context.proxyGuard }
  const [imageDataUrl, faviconDataUrl] = await Promise.all([
    metadata.imageUrl
      ? fetchImageDataUrl(metadata.imageUrl, IMAGE_TYPES, MAX_IMAGE_BYTES, imageContext)
      : null,
    fetchFaviconDataUrl(metadata.iconHref, page.url, imageContext)
  ])
  return {
    kind: 'page',
    ...(signal.aborted ? { retryable: true as const } : {}),
    preview: {
      url: page.url.href,
      title: metadata.title,
      description: metadata.description,
      siteName: metadata.siteName,
      imageDataUrl,
      faviconDataUrl
    }
  }
}

function fetchFaviconDataUrl(
  href: string,
  pageUrl: URL,
  context: LinkPreviewFetchContext
): Promise<string | null> {
  const inline = /^data:([^;,]+)[;,]/i.exec(href)
  if (inline) {
    const allowed =
      FAVICON_TYPES.has(inline[1].toLowerCase()) && href.length <= MAX_FAVICON_BYTES * 2
    return Promise.resolve(allowed ? href : null)
  }
  let iconUrl: string
  try {
    iconUrl = new URL(href, pageUrl).href
  } catch {
    return Promise.resolve(null)
  }
  return fetchImageDataUrl(iconUrl, FAVICON_TYPES, MAX_FAVICON_BYTES, context)
}

async function fetchImageDataUrl(
  url: string,
  mimeTypes: ReadonlySet<string>,
  maxBytes: number,
  context: LinkPreviewFetchContext,
  httpsOnly = false
): Promise<string | null> {
  const image = await fetchLinkPreviewResource(url, {
    kind: 'image',
    mimeTypes,
    maxBytes,
    ...context,
    httpsOnly
  })
  return image && image.body.length > 0
    ? `data:${image.mimeType};base64,${image.body.toString('base64')}`
    : null
}
