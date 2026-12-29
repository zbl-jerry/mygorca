import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { extractSync } from 'tar'
import { computeOrcadFullVersion } from '../orcad-distribution/server-bundle/orcad-artifact-version.mjs'
import { readOrcadMobileWebAssetFilenames } from '../orcad-distribution/server-bundle/orcad-mobile-web-bundle.mjs'
import {
  isOrcadNativeBinaryArtifact,
  orcadStandaloneTargetNativeArtifacts,
  orcadStandaloneArtifactFilenames
} from '../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'
import { verifyHostSignature } from './host-signature.mjs'
import { androidReceipt, digest, inventory } from './signed-artifacts.mjs'

const text = (file) => readFileSync(file, 'utf8')
const run = (tool, ...args) =>
  execFileSync(`/usr/bin/${tool}`, args, { encoding: 'utf8', timeout: 180000 })
const normalize = (pin) => pin.replaceAll(':', '').toLowerCase()

function checkFile(dir, record, name) {
  const path = join(dir, name)
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0)
  assert.equal(record.name, name)
  assert.equal(record.bytes, stat.size)
  assert.equal(record.sha256, digest(path))
  return path
}

export function extractPackage(file, work, folder) {
  const seen = new Set()
  extractSync({
    strict: true,
    cwd: work,
    file,
    filter(path, entry) {
      assert(['Directory', 'File'].includes(entry.type))
      assert(path.startsWith(`${folder}/`) && !/[\r\n\\]/.test(path))
      const name = path.replace(/\/$/, '')
      assert(!name.split('/').some((part) => ['', '.', '..'].includes(part)))
      assert(!seen.has(name))
      seen.add(name)
      return true
    }
  })
}

function hostPackage(dir, work, record, target, version, pin) {
  const { build, sha256, bytes } = record
  assert.equal(record.target, target)
  assert.equal(record.bundleVersion, version)
  assert.equal(record.signerSpkiSha256, pin)
  assert.match(build, /^[a-f0-9]{16}$/)
  const folder = `Mygorca-host-${target}-${build}`
  const archive = `${folder}.tar.gz`
  const file = checkFile(dir, record, archive)
  const sidecar = checkFile(dir, record.signature, `${archive}.sig.json`)
  verifyHostSignature({ archive, target, build, version, sha256, bytes }, text(sidecar), pin)
  extractPackage(file, work, folder)
  const root = join(work, folder)
  const files = inventory(root)
  const names = [
    ...orcadStandaloneArtifactFilenames(target, readOrcadMobileWebAssetFilenames(root), true),
    '.version',
    'daemon-relay-entry.js',
    ...(target === 'darwin-arm64' ? ['orca-socket-owner'] : [])
  ].sort()
  assert.deepEqual(
    files.map((f) => f.name).sort(),
    [...names, 'LICENSE', 'README.md', 'SHA256SUMS'].sort()
  )
  const sums = new Map(files.map((f) => [f.name, f.sha256]))
  const lines = [...names, 'LICENSE', 'README.md'].map((name) => `${sums.get(name)}  ${name}\n`)
  assert.equal(lines.length, record.checkedFiles)
  assert.equal(text(join(root, 'SHA256SUMS')), lines.join(''))
  assert.equal(sums.get('orcad'), record.orcadSha256)
  assert.equal(record.orcadSha256.slice(0, 16), build)
  assert.equal(text(join(root, '.server-target')), `${target}\n`)
  assert.equal(text(join(root, '.build-hash')), `${build}\n`)
  assert.equal(text(join(root, '.version')), `${record.orcadVersion}\n`)
  assert.equal(
    computeOrcadFullVersion(root, { target, standalone: true, selfHosted: true }),
    record.orcadVersion
  )
  for (const name of names) {
    if (isOrcadNativeBinaryArtifact(name) || name === 'orca-socket-owner') {
      assert(lstatSync(join(root, name)).mode & 0o111)
    }
  }
  return names.map((name) => ({ name, sha256: sums.get(name) }))
}

export function verifyMac(path, id, pin, work) {
  const prefix = join(work, `${id}-`)
  run('codesign', '-d', `--extract-certificates=${prefix}`, path)
  const cert = new X509Certificate(readFileSync(`${prefix}0`))
  assert.equal(normalize(cert.fingerprint256), pin)
  assert(!cert.ca && cert.issuer === cert.subject && cert.verify(cert.publicKey))
  assert(cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3'))
  assert(Date.now() >= cert.validFromDate && Date.now() < cert.validToDate)
  run(
    'codesign',
    '--verify',
    '--strict',
    '--all-architectures',
    ...(path.endsWith('.app') ? ['--deep'] : []),
    `-R=identifier "${id}" and certificate leaf = H"${cert.fingerprint.replaceAll(':', '')}"`,
    path
  )
}

export function verifyPackages(dir, work, candidate, pins, checkFeed) {
  const { desktop, android, hosts } = candidate
  const [, version] = /^Mygorca-(\d+(?:\.\d+){2,3})-arm64\.dmg$/.exec(desktop.name)
  const dmg = checkFile(dir, desktop, `Mygorca-${version}-arm64.dmg`)
  const { bytes: _bytes, ...report } = desktop
  assert.deepEqual(JSON.parse(text(`${dmg}.json`)), report)
  assert.equal(report.signing, 'local-self-signed')
  assert.equal(report.notarized, false)
  assert.equal(normalize(report.certificateSha256), pins.macSha256)
  assert.equal(android.package, 'com.mygorca.app')
  assert.match(android.versionName, /^\d+(?:\.\d+){2,3}$/)
  assert(Number.isSafeInteger(android.versionCode) && android.versionCode > 0)
  process.env.MYGORCA_ANDROID_APK = checkFile(
    dir,
    android,
    `Mygorca-${android.versionName}-${android.versionCode}.apk`
  )
  const apk = androidReceipt({
    androidVersion: android.versionName,
    androidVersionCode: android.versionCode,
    androidPush: false,
    androidUpdateUrl: null
  })
  assert.equal(apk.certificateSha256, pins.androidSha256)
  assert.equal(android.certificateSha256, pins.androidSha256)
  assert.equal(apk.sha256, android.sha256)
  assert.equal(hosts.length, 2)
  const mac = hostPackage(dir, work, hosts[0], 'darwin-arm64', version, pins.hostSpkiSha256)
  hostPackage(dir, work, hosts[1], 'linux-x64-glibc', version, pins.hostSpkiSha256)
  assert.equal(hosts[0].build, report.orcadBuildHash)
  assert.equal(hosts[0].orcadVersion, report.orcadVersion)
  const id = 'com.mygorca.desktop'
  verifyMac(dmg, `${id}.dmg`, pins.macSha256, work)
  run('hdiutil', 'verify', '-quiet', dmg)
  const mount = join(work, 'volume')
  mkdirSync(mount)
  run('hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg)
  try {
    const app = join(mount, 'Mygorca.app')
    assert(lstatSync(app).isDirectory())
    verifyMac(app, id, pins.macSha256, work)
    assert.equal(
      run('plutil', '-extract', 'CFBundleVersion', 'raw', join(app, 'Contents/Info.plist')).trim(),
      version
    )
    const root = join(app, 'Contents/Resources/orcad-runtime')
    const actual = inventory(root).map(({ name, sha256 }) => ({ name, sha256 }))
    assert.deepEqual(
      actual.sort((a, b) => a.name.localeCompare(b.name)),
      mac.sort((a, b) => a.name.localeCompare(b.name))
    )
    for (const name of [
      ...orcadStandaloneTargetNativeArtifacts('darwin-arm64'),
      'orca-socket-owner'
    ]) {
      verifyMac(join(root, name), `${id}.${basename(name)}`, pins.macSha256, work)
    }
    return checkFeed(app, version)
  } finally {
    run('hdiutil', 'detach', mount)
  }
}
