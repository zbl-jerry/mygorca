import { execFileSync, spawn } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isOfficialOrcaHost } from './host-service'

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function verifyHostArchiveSignature(
  metadata: {
    archive: string
    target: string
    build: string
    version: string
    sha256: string
    bytes: number
  },
  rawSigJson: string,
  pin: string
): void {
  const parsed = JSON.parse(rawSigJson) as { publicKey?: string; signature?: string }
  if (!parsed.publicKey || !parsed.signature) {
    throw new Error('Malformed host signature sidecar')
  }
  const key = createPublicKey({
    key: Buffer.from(parsed.publicKey, 'base64'),
    type: 'spki',
    format: 'der'
  })
  const der = key.export({ type: 'spki', format: 'der' })
  const sigBytes = Buffer.from(parsed.signature, 'base64')
  const expectedEnvelope = `${JSON.stringify(
    {
      ...metadata,
      fingerprint: sha256Hex(der),
      publicKey: der.toString('base64'),
      signature: sigBytes.toString('base64')
    },
    null,
    2
  )}\n`
  const payload = Buffer.from(JSON.stringify(metadata))
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    sha256Hex(der) !== pin ||
    expectedEnvelope !== rawSigJson ||
    !verify(null, payload, key, sigBytes)
  ) {
    throw new Error('Host signature, signing identity, or release metadata mismatch')
  }
}

export async function verifyArchiveBundleContents(
  archiveData: Buffer,
  bundleDirName: string,
  target: string,
  build: string
): Promise<void> {
  for (const [file, expected] of [
    ['.server-target', target],
    ['.build-hash', build]
  ] as const) {
    const content = execFileSync('/usr/bin/tar', ['-xzOf', '-', `${bundleDirName}/${file}`], {
      input: archiveData,
      encoding: 'utf8',
      maxBuffer: 4096,
      timeout: 60000,
      env: { PATH: '/usr/bin:/bin' }
    })
    if (content !== `${expected}\n`) {
      throw new Error(`Unexpected archive ${file}`)
    }
  }
  const tar = spawn('/usr/bin/tar', ['-xzOf', '-', `${bundleDirName}/orcad`], {
    env: { PATH: '/usr/bin:/bin' },
    timeout: 60000,
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const hash = createHash('sha256')
  let size = 0
  const [[code]] = await Promise.all([
    once(tar, 'close'),
    pipeline([archiveData], tar.stdin),
    pipeline(tar.stdout, async (chunks) => {
      for await (const chunk of chunks) {
        size += (chunk as Buffer).length
        hash.update(chunk as Buffer)
      }
    })
  ])
  if (code !== 0 || !size || hash.digest('hex').slice(0, 16) !== build) {
    throw new Error('Missing or mismatched orcad executable inside archive')
  }
}

function githubReleasePrefix(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  if (host !== 'github.com' || url.port !== '') {
    return null
  }
  if (url.pathname.includes('%') || url.pathname.split('/').includes('..')) {
    return null
  }
  const parts = url.pathname.replace(/^\/+/, '').split('/')
  if (parts.length < 3 || !parts[0] || !parts[1] || parts[2].toLowerCase() !== 'releases') {
    return null
  }
  if (parts[0].toLowerCase() === 'stablyai' && parts[1].toLowerCase() === 'orca') {
    return null
  }
  return `/${parts[0].toLowerCase()}/${parts[1].toLowerCase()}/releases/`
}

function isOfficialGithubRepoUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  if (host !== 'github.com') {
    return false
  }
  let decodedPath = url.pathname
  try {
    decodedPath = decodeURIComponent(url.pathname)
  } catch {
    return true
  }
  const parts = decodedPath.replace(/^\/+/, '').split('/')
  return parts[0]?.toLowerCase() === 'stablyai' && parts[1]?.toLowerCase() === 'orca'
}

function isGithubAssetRedirectUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  return (
    url.port === '' &&
    (host === 'objects.githubusercontent.com' || host === 'release-assets.githubusercontent.com')
  )
}

export async function fetchSameOriginHttpsBytes(urlString: string): Promise<Buffer> {
  const initial = new URL(urlString)
  if (
    initial.protocol !== 'https:' ||
    initial.username ||
    initial.password ||
    isOfficialOrcaHost(initial.hostname) ||
    isOfficialGithubRepoUrl(initial)
  ) {
    throw new Error('Only self-hosted HTTPS URLs without credentials are allowed')
  }
  const githubPrefix = githubReleasePrefix(initial)
  let current = initial
  for (let hops = 0; hops < 5; hops++) {
    const response = await fetch(current.toString(), {
      redirect: 'manual',
      signal: AbortSignal.timeout(120000)
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) {
        throw new Error(
          `Refused HTTP redirect (${response.status}) while fetching self-hosted host artifact`
        )
      }
      const next = new URL(location, current)
      const sameOrigin = githubPrefix
        ? next.origin === initial.origin && githubReleasePrefix(next) === githubPrefix
        : next.origin === initial.origin
      const allowedGithubAsset = githubPrefix !== null && isGithubAssetRedirectUrl(next)
      if (
        next.protocol !== 'https:' ||
        next.username ||
        next.password ||
        isOfficialOrcaHost(next.hostname) ||
        isOfficialGithubRepoUrl(next) ||
        (!sameOrigin && !allowedGithubAsset)
      ) {
        throw new Error(
          `Refused HTTP redirect (${response.status}) while fetching self-hosted host artifact`
        )
      }
      current = next
      continue
    }
    if (!response.ok) {
      throw new Error(`Download failed with HTTP ${response.status}`)
    }
    return Buffer.from(await response.arrayBuffer())
  }
  throw new Error('Too many HTTP redirects while fetching self-hosted host artifact')
}

export function verifyExtractedChecksums(extractedRoot: string): void {
  const sumsPath = join(extractedRoot, 'SHA256SUMS')
  if (!existsSync(sumsPath)) {
    throw new Error('Missing SHA256SUMS inside host archive')
  }
  const lines = readFileSync(sumsPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) {
    throw new Error('Empty SHA256SUMS inside host archive')
  }
  for (const line of lines) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line)
    if (!match) {
      throw new Error(`Malformed SHA256SUMS entry: ${line}`)
    }
    const [, expectedDigest, relPath] = match
    if (relPath.startsWith('/') || relPath.includes('..')) {
      throw new Error(`Unsafe path in SHA256SUMS: ${relPath}`)
    }
    const actualDigest = sha256Hex(readFileSync(join(extractedRoot, relPath)))
    if (actualDigest !== expectedDigest) {
      throw new Error(`Checksum mismatch for ${relPath}`)
    }
  }
}
