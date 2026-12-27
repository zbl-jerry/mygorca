import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import sourcePackage from '../package.json' with { type: 'json' }

// MyGo downloads delta bases in the CLI, outside the application's HTTP client.
export function restrictUpdateDownloads(source, origin) {
  if (
    createHash('sha256').update(source).digest('hex') !==
    '29708311a3df358a451e656f01d0e2ba4bbf4b91db41f4a09c2e0d3c40e0d251'
  ) {
    throw new Error('Review the MyGo update downloader before changing the pinned CLI')
  }
  return source
    .replace('\t"cmp"\n', '')
    .replace(
      /\t\/\/ A token, as CI[^]*?retryGet\(&http.Client\{Timeout: timeout\}, req\)/,
      () => `\tif req.URL.Scheme != "https" || req.URL.User != nil || req.URL.Opaque != "" || "https://"+req.URL.Host != ${JSON.stringify(origin)} {
        return nil, errors.New("untrusted Mygorca delta source")
    }
    resp, err := retryGet(&http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error {
        return errors.New("Mygorca update redirects are disabled")
    }}, req)`
    )
    .replace(
      'warnf("No delta updates for %s: %v", target, err)',
      'return nil, errors.New("could not verify Mygorca delta manifest source")'
    )
    .replace(
      /warnf\("No delta update from %s for %s: %v", bases\[i\].Version, target, r.err\)\s+continue/,
      'return nil, fmt.Errorf("could not verify Mygorca delta base %s", bases[i].Version)'
    )
}

export function validateSigning(identity, profile) {
  if (!/^Developer ID Application: .+ \([A-Z0-9]{10}\)$/.test(identity)) {
    throw new Error('MYGORCA_SIGN_IDENTITY must be a full Developer ID Application identity')
  }
  if (!profile?.trim()) {
    throw new Error('Missing MYGORCA_NOTARY_KEYCHAIN_PROFILE')
  }
}

export function verifySignedArtifact(path, identity) {
  const requirement = `anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.CN] = ${JSON.stringify(identity)}`
  execFileSync(
    '/usr/bin/codesign',
    [
      '--verify',
      '--strict',
      ...(path.endsWith('.app') ? ['--deep'] : []),
      `-R=${requirement}`,
      path
    ],
    { stdio: 'inherit' }
  )
  execFileSync('/usr/bin/xcrun', ['stapler', 'validate', path], { stdio: 'inherit' })
}

export function buildPolicy(mode, defaultVersion, env) {
  const signed = mode === 'developer-id'
  const version = env.MYGORCA_VERSION ?? (signed ? '' : defaultVersion)
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error('Expected three or four numeric version components')
  }
  const upstreamTag = env.MYGORCA_UPSTREAM_TAG || (signed ? '' : `v${sourcePackage.version}`)
  if (!/^[a-zA-Z0-9._-]+$/.test(upstreamTag)) {
    throw new Error('Invalid upstream tag')
  }
  const personal =
    mode === 'self-signed' &&
    (env.MYGORCA_PERSONAL_UPDATE_URL !== undefined ||
      env.MYGORCA_PERSONAL_UPDATE_PUBLIC_KEY !== undefined)
  if (!signed && !personal) {
    return { version, trust: { mode, upstreamTag } }
  }
  const signingIdentity = env.MYGORCA_SIGN_IDENTITY
  if (signed) {
    validateSigning(signingIdentity, env.MYGORCA_NOTARY_KEYCHAIN_PROFILE)
  }
  if (personal && !env.MYGORCA_VERSION) {
    throw new Error('Personal updates require MYGORCA_VERSION')
  }
  const url = new URL(personal ? env.MYGORCA_PERSONAL_UPDATE_URL : env.MYGORCA_UPDATE_URL)
  if (
    url.protocol !== 'https:' ||
    !/^[a-zA-Z0-9.:[\]_-]+$/.test(url.host) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /(^|\.)(onorca|orca)\.dev\.?$/i.test(url.hostname) ||
    (url.hostname.toLowerCase() === 'github.com' && /^\/stablyai\/orca(\/|$)/i.test(url.pathname))
  ) {
    throw new Error('Supply a self-hosted HTTPS update directory')
  }
  const publicKey = personal
    ? env.MYGORCA_PERSONAL_UPDATE_PUBLIC_KEY
    : env.MYGORCA_UPDATE_PUBLIC_KEY
  if (personal) {
    if (!/^\/[A-Za-z0-9._~/-]*$/.test(url.pathname) || /[?#]/.test(url.href)) {
      throw new Error('Expected a simple HTTPS personal update directory')
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/`
    if (
      !publicKey ||
      Buffer.from(publicKey, 'base64').length !== 32 ||
      Buffer.from(publicKey, 'base64').toString('base64') !== publicKey
    ) {
      throw new Error('Expected a base64 Ed25519 MYGORCA_PERSONAL_UPDATE_PUBLIC_KEY')
    }
  }
  if (!publicKey?.trim()) {
    throw new Error('Missing MYGORCA_UPDATE_PUBLIC_KEY')
  }
  return {
    version,
    trust: {
      mode,
      upstreamTag,
      ...(signed ? { signingIdentity } : {}),
      updateUrl: url.href,
      updatePublicKeySha256: createHash('sha256').update(publicKey).digest('hex')
    },
    updates: { url: url.href, publicKey, deltas: 3 }
  }
}
