export function normalizeOrcaProfileAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const source = value.trim()
  if (source.length > 2048 || !/^https:\/\//i.test(source)) {
    return undefined
  }
  try {
    const url = new URL(source)
    const host = url.hostname.replace(/\.$/, '')
    if (
      url.username ||
      url.password ||
      url.port ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ||
      /^[0-9.]+$/.test(host) ||
      /\.(?:localhost|local|internal|lan|home\.arpa)$/.test(host)
    ) {
      return undefined
    }
    url.hash = ''
    return url.href.length <= 2048 ? url.href : undefined
  } catch {
    return undefined
  }
}
