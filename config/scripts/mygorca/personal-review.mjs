import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { buildPolicy } from '../../../mygo-desktop/build-update-policy.mjs'
import { digest, inventory } from './signed-artifacts.mjs'
import { runUpdateTool } from './personal-update-tool.mjs'
import { extractPackage, verifyMac, verifyPackages } from './personal-review-packages.mjs'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
function read(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0 && stat.size < 1024 * 1024)
  return readFileSync(path)
}

function checkImages(images) {
  assert(Array.isArray(images) && images.length === 2)
  for (const [i, service] of ['relay-auth', 'relay'].entries()) {
    const image = images[i]
    assert.match(image.tag, new RegExp(`^mygorca-${service}:[a-zA-Z0-9._-]+$`))
    assert.equal(image.platform, 'linux/amd64')
    assert(Number.isSafeInteger(image.localBytes) && image.localBytes > 0)
    assert.match(image.manifestDigest, /^sha256:[0-9a-f]{64}$/)
    assert.match(image.configDigest, /^sha256:[0-9a-f]{64}$/)
  }
  assert.equal(new Set(images.flatMap((i) => [i.manifestDigest, i.configDigest])).size, 4)
}

export function verifyFeed(dir, work, app, version, pins) {
  assert(lstatSync(dir).isDirectory())
  const { updates } = buildPolicy('self-signed', '', {
    MYGORCA_VERSION: version,
    MYGORCA_PERSONAL_UPDATE_URL: pins.updateUrl,
    MYGORCA_PERSONAL_UPDATE_PUBLIC_KEY: pins.updatePublicKey
  })
  assert(updates && updates.url === pins.updateUrl)
  const policy = 'Contents/Resources/personal-update.json'
  assert.equal(read(join(app, policy)).toString(), JSON.stringify(updates))
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(updates.publicKey, 'base64').toString('base64url')
    }
  })
  const name = 'update-darwin-arm64.json'
  const raw = read(join(dir, name))
  const sig = read(join(dir, `${name}.sig`))
  assert(verify(null, raw, key, sig), 'Invalid personal feed signature')
  const manifest = JSON.parse(raw)
  assert.equal(manifest.version, version)
  assert(
    Array.isArray(manifest.deltas) && manifest.deltas.length >= 1 && manifest.deltas.length <= 3
  )
  let assetBase = updates.url
  const rawAssetUrl = process.env.MYGORCA_PERSONAL_UPDATE_ASSET_URL?.trim()
  if (rawAssetUrl) {
    const parsed = URL.parse(rawAssetUrl)
    const feedUrl = new URL(updates.url)
    assert(
      parsed &&
        parsed.protocol === 'https:' &&
        parsed.origin === feedUrl.origin &&
        !parsed.username &&
        !parsed.password &&
        !parsed.search &&
        !parsed.hash &&
        /^\/[A-Za-z0-9._~/-]*$/.test(parsed.pathname) &&
        !parsed.pathname.split('/').includes('..'),
      'Invalid MYGORCA_PERSONAL_UPDATE_ASSET_URL'
    )
    const feedGithub = updates.url.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/)/i)
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/`
    if (feedGithub) {
      assert(
        parsed.href.toLowerCase().startsWith(feedGithub[1].toLowerCase()),
        `MYGORCA_PERSONAL_UPDATE_ASSET_URL must stay under ${feedGithub[1]}`
      )
    }
    assetBase = parsed.href
  }
  const files = { [name]: sha256(raw), [`${name}.sig`]: sha256(sig) }
  function artifact(record, kind, from) {
    const suffix = kind === 'archive' ? '.tar.gz' : `-from-${from}.delta`
    const file = `mygorca-${version}-darwin-arm64${suffix}`
    assert(!Object.hasOwn(files, file))
    const allowedUrls = new Set([updates.url + file, assetBase + file])
    const githubLatestPrefix = updates.url.match(
      /^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/)latest\/download\/$/i
    )
    if (githubLatestPrefix) {
      allowedUrls.add(`${githubLatestPrefix[1]}download/v${version}/${file}`)
    }
    assert(allowedUrls.has(record.url), `Unexpected update artifact url: ${record.url}`)
    const path = join(dir, file)
    const stat = lstatSync(path)
    assert(stat.isFile() && stat.size > 0 && stat.size === record.size)
    const hash = digest(path)
    // MyGo internal/update.File.Statement binds the signed bytes to this app, platform and version.
    const statement = `mygo-update-file-2\napp com.mygorca.desktop\nkind ${kind}\ntarget darwin-arm64\nversion ${version}\nfrom ${from}\nsha256 ${hash}\n`
    assert(verify(null, Buffer.from(hash, 'hex'), key, Buffer.from(record.signature, 'base64')))
    assert(verify(null, Buffer.from(statement), key, Buffer.from(record.signature2, 'base64')))
    files[file] = hash
    return path
  }
  const archive = artifact(manifest, 'archive', '')
  const bases = manifest.deltas.map((d) => d.from).sort()
  assert.deepEqual(Object.keys(manifest.personalBases).sort(), bases)
  assert.deepEqual(Object.keys(pins.deltaBases).sort(), bases)
  const apply = ['reconstruct']
  const copies = []
  for (const delta of manifest.deltas) {
    assert.match(delta.from, /^\d+(?:\.\d+){2,3}$/)
    assert(delta.from.localeCompare(version, 'en', { numeric: true }) < 0)
    const patch = artifact(delta, 'delta', delta.from)
    const { app: base, executableSha256 } = pins.deltaBases[delta.from]
    assert(isAbsolute(base) && lstatSync(base).isDirectory() && base.endsWith('.app'))
    assert(!realpathSync(base).startsWith(realpathSync(dirname(dir)) + sep))
    assert.equal(digest(join(base, 'Contents/MacOS/Mygorca')), executableSha256)
    assert.equal(manifest.personalBases[delta.from], executableSha256)
    assert.equal(read(join(base, policy)).toString(), JSON.stringify(updates))
    const from = execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleVersion', 'raw', join(base, 'Contents/Info.plist')],
      { encoding: 'utf8' }
    ).trim()
    assert.equal(from, delta.from)
    const folder = join(work, `from-${from}`)
    mkdirSync(folder)
    verifyMac(base, 'com.mygorca.desktop', pins.macSha256, folder)
    const copy = join(folder, 'Mygorca.app')
    copies.push(copy)
    apply.push(patch, from, version, base, copy)
  }
  assert.deepEqual(readdirSync(dir).sort(), Object.keys(files).sort())
  runUpdateTool(apply)
  extractPackage(archive, work, 'Mygorca.app')
  const tree = (root) =>
    inventory(root).map((f) => ({
      ...f,
      executable: Boolean(lstatSync(join(root, f.name)).mode & 0o111)
    }))
  const expected = tree(app)
  for (const candidate of [join(work, 'Mygorca.app'), ...copies]) {
    assert.deepEqual(tree(candidate), expected)
  }
  return files
}

export function checkReview(path, candidateSha256) {
  const raw = read(path)
  const receipt = JSON.parse(raw)
  assert.equal(receipt.candidateSha256, candidateSha256)
  assert.equal(receipt.approvedForPersonalUse, true)
  const records = new Set()
  for (const key of ['codexInteractiveApproval', 'egoLite', 'cuaDriver']) {
    const { name, sha256 } = receipt.evidence[key]
    assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
    const file = join(dirname(path), name)
    const stat = lstatSync(file)
    assert(stat.isFile() && stat.size > 0)
    assert.equal(digest(file), sha256)
    assert(!records.has(sha256))
    records.add(sha256)
  }
  return sha256(raw)
}

function main([bundle, pinFile, review, ...extra]) {
  assert(
    process.platform === 'darwin' && !process.env.CI && !process.env.GITHUB_ACTIONS,
    'Local macOS review only'
  )
  assert(
    bundle && pinFile && !extra.length,
    'Usage: node personal-review.mjs BUNDLE PINS.json [REVIEW.json]'
  )
  const dir = realpathSync(bundle)
  for (const file of [pinFile, review].filter(Boolean)) {
    assert(!realpathSync(file).startsWith(dir + sep), 'Keep trust and approval outside the bundle')
  }
  const trust = read(pinFile)
  const pins = JSON.parse(trust)
  assert.equal(pins.scope, 'persistent-personal')
  for (const pin of [pins.macSha256, pins.androidSha256, pins.hostSpkiSha256]) {
    assert.match(pin, /^[0-9a-f]{64}$/)
  }
  const raw = read(join(dir, 'inventory.json'))
  const candidate = JSON.parse(raw)
  assert(Array.isArray(candidate.hosts) && candidate.hosts.length === 2)
  assert.equal(candidate.scope, 'personal-mixed-builds')
  assert.equal(candidate.publicRelease, false)
  assert.equal(candidate.pushEnabled, false)
  assert(!candidate.releaseBlocked?.includes('disposable-ci-identities'))
  checkImages(candidate.images)
  assert.deepEqual(candidate.images, pins.images)
  const work = mkdtempSync(join(tmpdir(), 'mygorca-review-'))
  try {
    const feed = verifyPackages(dir, work, candidate, pins, (app, version) =>
      verifyFeed(join(dir, 'feed'), work, app, version, pins)
    )
    assert(read(join(dir, 'inventory.json')).equals(raw))
    assert(read(pinFile).equals(trust))
    for (const record of [
      candidate.desktop,
      candidate.android,
      ...candidate.hosts,
      ...candidate.hosts.map((h) => h.signature)
    ]) {
      assert.equal(digest(join(dir, record.name)), record.sha256)
    }
    const inputs = { inventorySha256: sha256(raw), pinsSha256: sha256(trust), feed }
    const candidateSha256 = sha256(JSON.stringify(inputs))
    const reviewSha256 = review ? checkReview(review, candidateSha256) : undefined
    console.log(
      JSON.stringify(
        {
          publicRelease: false,
          approvedForPersonalUse: Boolean(reviewSha256),
          candidateSha256,
          reviewSha256,
          ...inputs
        },
        null,
        2
      )
    )
    if (!reviewSha256) {
      process.exitCode = 2
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  process.umask(0o077)
  main(process.argv.slice(2))
}
