import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { listSync } from 'tar'
import { verifyHostSignature } from './host-signature.mjs'
import { digest } from './signed-artifacts.mjs'

process.umask(0o077)
const [bundle, pinFile, ...extra] = process.argv.slice(2)
assert(bundle && pinFile && !extra.length, 'Usage: node personal-inventory.mjs BUNDLE PINS.json')
const dir = realpathSync(bundle)
assert(!realpathSync(pinFile).startsWith(dir + sep), 'Keep pins outside the bundle')
const names = readdirSync(dir)
assert(!names.includes('inventory.json'), 'Choose a new bundle directory')

function text(path) {
  assert(lstatSync(path).isFile())
  return readFileSync(path, 'utf8')
}
function record(name) {
  const path = join(dir, name)
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.size > 0)
  return { name, bytes: stat.size, sha256: digest(path) }
}
function one(pattern) {
  const matches = names.filter((name) => pattern.test(name))
  assert.equal(matches.length, 1, `Expected exactly one ${pattern}`)
  return matches[0]
}

const pins = JSON.parse(text(pinFile))
assert.equal(pins.scope, 'persistent-personal')
const dmg = record(one(/\.dmg$/))
const [, version] = /^Mygorca-(\d+(?:\.\d+){2,3})-arm64\.dmg$/.exec(dmg.name)
const report = JSON.parse(text(join(dir, `${dmg.name}.json`)))
assert.equal(report.name, dmg.name)
assert.equal(report.sha256, dmg.sha256)
assert.equal(report.certificateSha256.replaceAll(':', '').toLowerCase(), pins.macSha256)
assert.equal(report.signing, 'local-self-signed')
assert.equal(report.notarized, false)

const apk = record(one(/\.apk$/))
const [, versionName, code] = /^Mygorca-(\d+(?:\.\d+){2,3})-(\d+)\.apk$/.exec(apk.name)
const android = JSON.parse(text(join(dir, `android-${code}.json`)))
assert.equal(android.apk, apk.name)
assert.equal(android.sha256, apk.sha256)
assert.equal(android.bytes, apk.bytes)
assert.equal(android.package, 'com.mygorca.app')
assert.equal(android.versionName, versionName)
assert.equal(android.versionCode, Number(code))
assert.equal(android.certificateSha256, pins.androidSha256)

function host(target) {
  const name = one(new RegExp(`^Mygorca-host-${target}-[a-f0-9]{16}\\.tar\\.gz$`))
  const archive = record(name)
  const signature = record(`${name}.sig.json`)
  const raw = text(join(dir, signature.name))
  const { build, fingerprint } = JSON.parse(raw)
  assert.equal(name, `Mygorca-host-${target}-${build}.tar.gz`)
  verifyHostSignature(
    { archive: name, target, build, version, sha256: archive.sha256, bytes: archive.bytes },
    raw,
    pins.hostSpkiSha256
  )
  const root = name.slice(0, -'.tar.gz'.length)
  const entries = new Map()
  listSync(
    {
      file: join(dir, name),
      strict: true,
      onEntry(entry) {
        assert(entry.type === 'File' && !entries.has(entry.path))
        entries.set(
          entry.path,
          entry.path === `${root}/orcad`
            ? createHash('sha256').update(entry.bytes()).digest('hex')
            : entry.text().trim()
        )
      }
    },
    ['orcad', '.version', 'SHA256SUMS'].map((file) => `${root}/${file}`)
  )
  const orcadSha256 = entries.get(`${root}/orcad`)
  assert.equal(orcadSha256.slice(0, 16), build)
  return {
    ...archive,
    target,
    build,
    orcadVersion: entries.get(`${root}/.version`),
    orcadSha256,
    checkedFiles: entries.get(`${root}/SHA256SUMS`).split('\n').length,
    signature,
    signerSpkiSha256: fingerprint,
    bundleVersion: version
  }
}

const hosts = ['darwin-arm64', 'linux-x64-glibc'].map(host)
assert.equal(hosts[0].build, report.orcadBuildHash)
assert.equal(hosts[0].orcadVersion, report.orcadVersion)
const supplied = names.includes('service-images.json')
const images = supplied ? JSON.parse(text(join(dir, 'service-images.json'))) : pins.images
assert(Array.isArray(images) && images.length === 2)
assert.deepEqual(images, pins.images)
const inventory = {
  scope: 'personal-mixed-builds',
  publicRelease: false,
  sameBuildRun: false,
  desktop: { ...report, ...dmg },
  android: {
    ...apk,
    versionName,
    versionCode: android.versionCode,
    package: android.package,
    certificateSha256: android.certificateSha256
  },
  hosts,
  serviceEvidence: supplied
    ? 'service-images.json matched pinned records'
    : 'inherited from operator-reviewed pins; no live deployment check',
  images,
  pushEnabled: false
}
writeFileSync(join(dir, 'inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`, {
  flag: 'wx'
})
