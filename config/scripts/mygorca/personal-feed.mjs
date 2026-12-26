import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildPolicy } from '../../../mygo-desktop/build-update-policy.mjs'
import { checkPrivate, localCertificate } from '../../../mygo-desktop/local-signing.mjs'
import { runUpdateTool } from './personal-update-tool.mjs'

process.umask(0o077)
const [app, output, ...bases] = process.argv.slice(2)
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !output || bases.length > 3) {
  throw new Error(
    'Usage on Apple Silicon: node personal-feed.mjs NEW.app OUTPUT_DIR [BASE.app ...] (up to three bases)'
  )
}
const { updates, version } = buildPolicy('self-signed', '', process.env)
if (!updates) {
  throw new Error('Personal update configuration required')
}
let assetUrl = updates.url
const rawAssetUrl = process.env.MYGORCA_PERSONAL_UPDATE_ASSET_URL?.trim()
if (rawAssetUrl) {
  const parsed = new URL(rawAssetUrl)
  const expectedOrigin = new URL(updates.url).origin
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== expectedOrigin ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !/^\/[A-Za-z0-9._~/-]*$/.test(parsed.pathname)
  ) {
    throw new Error('Invalid MYGORCA_PERSONAL_UPDATE_ASSET_URL')
  }
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/`
  assetUrl = parsed.href
}
const keyFile = process.env.MYGORCA_PERSONAL_UPDATE_PRIVATE_KEY_FILE
if (!keyFile) {
  throw new Error('Missing MYGORCA_PERSONAL_UPDATE_PRIVATE_KEY_FILE')
}
checkPrivate(keyFile)
if (existsSync(output)) {
  throw new Error('Choose a new feed directory')
}
const leaf = localCertificate().fingerprint.replaceAll(':', '')
const requirement = `-R=identifier "com.mygorca.desktop" and certificate leaf = H"${leaf}"`
const work = mkdtempSync(join(dirname(resolve(output)), '.personal-feed-'))
try {
  const feed = join(work, 'feed')
  mkdirSync(feed)
  const inputs = [app, ...bases].flatMap((source, i) => {
    const bundle = join(work, String(i), 'Mygorca.app')
    mkdirSync(dirname(bundle))
    execFileSync('/usr/bin/ditto', [resolve(source), bundle])
    execFileSync('/usr/bin/codesign', [
      '--verify',
      '--deep',
      '--strict',
      '--all-architectures',
      requirement,
      bundle
    ])
    const found = execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleVersion', 'raw', join(bundle, 'Contents/Info.plist')],
      { encoding: 'utf8' }
    ).trim()
    if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(found) || (i === 0 && found !== version)) {
      throw new Error('Unexpected personal bundle version')
    }
    const policy = join(bundle, 'Contents/Resources/personal-update.json')
    if (readFileSync(policy, 'utf8') !== JSON.stringify(updates)) {
      throw new Error('Wrong personal feed or key')
    }
    return [bundle, found]
  })
  runUpdateTool([feed, assetUrl, updates.publicKey, ...inputs], readFileSync(keyFile))
  renameSync(feed, resolve(output))
} finally {
  rmSync(work, { recursive: true, force: true })
}
