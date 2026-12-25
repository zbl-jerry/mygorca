import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import mobileConfig from '../../../mobile/app.config.js'
import { ORCAD_VERSION } from '../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { verifyHostSignature } from './host-signature.mjs'
import { sourceProtocols, sourceRpcPolicy } from './source-protocols.mjs'
import { assessCandidate } from './acceptance.mjs'

const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const source = (file) => json(join(import.meta.dirname, '../../..', file))
const mobile = mobileConfig({ config: source('mobile/app.json').expo })
const version = source('mygo-desktop/mygo.json').version.replace(/\d+$/, (n) =>
  String(Number(n) + 1)
)
const { GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = process.env
const cohort = { sha, run, attempt, version }
const jobs = {
  'macos-15': 'darwin-arm64',
  'ubuntu-24.04': 'linux-x64-glibc',
  android: 'android',
  cloud: 'cloud'
}
const images = ['orca-relay-auth:local', 'orca-relay:local', 'orca-push:local']
const digest = /^[0-9a-f]{64}$/
const [command, dir, pin] = process.argv.slice(2)

async function file(path) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) {
    hash.update(bytes)
  }
  return { name: basename(path), bytes: statSync(path).size, sha256: hash.digest('hex') }
}
function checkFile(record, name) {
  assert.equal(record.name, name)
  assert(Number.isSafeInteger(record.bytes) && record.bytes > 0)
  assert.match(record.sha256, digest)
}
async function collect(target) {
  if (target === 'cloud') {
    return { images: json(dir) }
  }
  if (target === 'android') {
    return {
      apk: await file(dir),
      certificateSha256: pin,
      package: mobile.android.package,
      versionName: mobile.version,
      versionCode: mobile.android.versionCode
    }
  }
  const stage = json(join(dir, 'mygorca-verification', `${target}.json`))
  let desktop
  if (target === 'darwin-arm64') {
    const path = join(dir, 'mygorca-macos', `Mygorca-${version}-arm64.dmg`)
    const report = json(`${path}.json`)
    const dmg = await file(path)
    assert.equal(report.sha256, dmg.sha256)
    assert.equal(report.name, dmg.name)
    desktop = {
      ...report,
      ...dmg,
      certificateSha256: report.certificateSha256.replaceAll(':', '').toLowerCase()
    }
  }
  const build = desktop?.orcadBuildHash ?? stage.orcadBuildHash
  const path = join(dir, 'mygorca-hosts', `Mygorca-host-${target}-${build}.tar.gz`)
  const signature = json(`${path}.sig.json`)
  assert.equal(signature.fingerprint, pin)
  return {
    stage,
    desktop,
    host: await file(path),
    signature,
    portForward: json(join(dir, 'mygorca-verification', 'port-forward.json'))
  }
}
function checkVersion(value) {
  assert.equal(typeof value, 'string')
  assert(value.startsWith(`${ORCAD_VERSION}+`))
  assert.match(value.slice(ORCAD_VERSION.length + 1), /^[a-f0-9]{12}$/)
}
function check(record, target) {
  assert.deepEqual(record.cohort, cohort)
  assert.equal(record.target, target)
  if (target === 'cloud') {
    assert.deepEqual(
      record.images.map((i) => i.name),
      images
    )
    for (const image of record.images) {
      assert.equal(image.target, 'linux/amd64')
      assert.match(image.configDigest, /^sha256:[0-9a-f]{64}$/)
      assert(Number.isSafeInteger(image.bytes) && image.bytes > 0)
    }
    assert.equal(new Set(record.images.map((i) => i.configDigest)).size, images.length)
    return
  }
  if (target === 'android') {
    assert.equal(record.package, 'com.mygorca.app')
    assert.equal(record.versionName, mobile.version)
    assert.equal(record.versionCode, mobile.android.versionCode)
    assert.match(record.certificateSha256, digest)
    checkFile(record.apk, `Mygorca-${mobile.version}-${record.versionCode}.apk`)
    return
  }
  const { stage, desktop, host, signature } = record
  const { candidateId, evidence, releaseBlocked, performanceMeasured, ...input } = stage
  assert.deepEqual(
    { candidateId, evidence, releaseBlocked, performanceMeasured },
    assessCandidate(input)
  )
  assert.deepEqual(record.portForward, {
    sha,
    run,
    attempt,
    build: stage.orcadBuildHash,
    samePort: true,
    http: true,
    websocket: true,
    nonLoopbackRejected: true,
    controlRejected: true,
    revocationIsolated: true
  })
  assert.equal(stage.sha, sha)
  assert.equal(stage.workingTreeDirty, false)
  checkVersion(stage.orcadVersion)
  for (const [name, value] of [
    ['.version', stage.orcadVersion],
    ['.build-hash', stage.orcadBuildHash],
    ['.server-target', target]
  ]) {
    const metadata = stage.orcad.find((entry) => entry.name === name)
    checkFile(metadata, name)
    assert.equal(metadata.sha256, createHash('sha256').update(`${value}\n`).digest('hex'))
  }
  const index = stage.web.find((entry) => entry.name === 'web-index.html')
  checkFile(index, 'web-index.html')
  assert.equal(index.sha256, stage.webIndex)
  assert.equal(stage.target, target)
  assert.equal(stage.shell, version)
  assert.equal(stage.androidVersionCode, mobile.android.versionCode)
  assert.match(stage.orcadBuildHash, /^[a-f0-9]{16}$/)
  const stagedBinary = stage.orcad.find((entry) => entry.name === 'orcad')
  checkFile(stagedBinary, 'orcad')
  assert.equal(stagedBinary.sha256.slice(0, 16), stage.orcadBuildHash)
  assert.equal(stage.sourceVersion, source('package.json').version)
  assert.deepEqual(stage.protocols, sourceProtocols)
  assert.deepEqual(stage.rpcPolicy, sourceRpcPolicy)
  if (target === 'darwin-arm64') {
    checkFile(desktop, `Mygorca-${version}-arm64.dmg`)
    assert.match(desktop.certificateSha256, digest)
    assert.match(desktop.orcadBuildHash, /^[a-f0-9]{16}$/)
    checkVersion(desktop.orcadVersion)
    assert.notEqual(desktop.orcadBuildHash, stage.orcadBuildHash)
    assert.equal(desktop.signing, 'local-self-signed')
    assert.equal(desktop.notarized, false)
  } else {
    assert.equal(desktop, undefined)
  }
  assert.match(signature.fingerprint, digest)
  const build = desktop?.orcadBuildHash ?? stage.orcadBuildHash
  checkFile(host, `Mygorca-host-${target}-${build}.tar.gz`)
  verifyHostSignature(
    { archive: host.name, target, build, version, sha256: host.sha256, bytes: host.bytes },
    `${JSON.stringify(signature, null, 2)}\n`,
    signature.fingerprint
  )
}
function merge() {
  const folders = Object.keys(jobs).map((job) => `mygorca-manifest-${job}`)
  assert.deepEqual(readdirSync(dir).sort(), folders.sort())
  const records = Object.entries(jobs).map(([job, target]) => {
    const record = json(join(dir, `mygorca-manifest-${job}`, 'inventory.json'))
    check(record, target)
    return record
  })
  const [mac, linux] = records
  assert.deepEqual(mac.stage.protocols, linux.stage.protocols)
  assert.equal(mac.stage.sourceVersion, linux.stage.sourceVersion)
  return {
    cohort,
    records,
    releaseBlocked: [
      'disposable-ci-identities',
      ...new Set([...mac.stage.releaseBlocked, ...linux.stage.releaseBlocked])
    ]
  }
}
if (command === 'version') {
  console.log(version)
} else {
  assert.match(sha, /^[a-f0-9]{40}$/)
  assert.match(run, /^\d+$/)
  assert.match(attempt, /^\d+$/)
  assert.equal(process.env.ORCA_SELF_HOSTED, '1')
  let result
  if (command === 'merge') {
    result = merge()
  } else {
    assert(Object.hasOwn(jobs, command))
    const target = jobs[command]
    result = { cohort, target, ...(await collect(target)) }
    check(result, target)
  }
  console.log(JSON.stringify(result, null, 2))
}
