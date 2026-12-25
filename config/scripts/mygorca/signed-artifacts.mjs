import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { verifySignedArtifact } from '../../../mygo-desktop/build-update-policy.mjs'

export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
export function inventory(base, path = '') {
  const files = []
  for (const entry of readdirSync(join(base, path), { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )) {
    const name = join(path, entry.name)
    if (entry.isDirectory()) {
      files.push(...inventory(base, name))
    } else if (entry.isFile()) {
      files.push({ name, bytes: statSync(join(base, name)).size, sha256: digest(join(base, name)) })
    } else {
      throw new Error(`Unsupported resource ${name}`)
    }
  }
  return files
}

function signer(path, identity) {
  verifySignedArtifact(path, identity)
  const dir = mkdtempSync(join(tmpdir(), 'mygorca-signature-'))
  try {
    const prefix = join(dir, 'leaf-')
    execFileSync('/usr/bin/codesign', ['-d', `--extract-certificates=${prefix}`, path], {
      stdio: 'pipe'
    })
    return digest(`${prefix}0`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function desktopReceipt(build, inputId, version, identity) {
  const folder = join(build, 'darwin-arm64')
  if (!lstatSync(folder).isDirectory()) {
    throw new Error('Expected a regular signed output directory')
  }
  const certificateSha256 = signer(join(folder, 'Mygorca.app'), identity)
  if (signer(join(folder, `mygorca-${version}-arm64.dmg`), identity) !== certificateSha256) {
    throw new Error('Different signing certificates for app and disk image')
  }
  const files = inventory(folder)
  for (const name of [`mygorca-${version}-darwin-arm64.tar.gz`, 'update-darwin-arm64.json']) {
    if (!files.some((file) => file.name === name && file.bytes)) {
      throw new Error(`Missing signed update output ${name}`)
    }
  }
  return { inputId, certificateSha256, files }
}

export function androidReceipt(candidate) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  if (!sdk || !process.env.MYGORCA_ANDROID_APK) {
    throw new Error('Set ANDROID_HOME and MYGORCA_ANDROID_APK for release review')
  }
  const apk = resolve(process.env.MYGORCA_ANDROID_APK)
  const tools = join(sdk, 'build-tools', process.env.ANDROID_BUILD_TOOLS || '37.0.0')
  const stat = lstatSync(apk)
  if (!stat.isFile()) {
    throw new Error('Expected a regular Android package')
  }
  const sha256 = digest(apk)
  const signature = execFileSync(
    join(tools, 'apksigner'),
    ['verify', '--verbose', '--print-certs', apk],
    { encoding: 'utf8' }
  )
  const certificates = [
    ...signature.matchAll(
      /^(?:Signer #1|V3\.[01] Signer:) certificate SHA-256 digest: ([0-9a-f]{64})$/gm
    )
  ]
  if (
    certificates.length !== 1 ||
    !/^Number of signers: 1$/m.test(signature) ||
    ![2, 3].every((v) => new RegExp(`^Verified using v${v} scheme .*: true$`, 'm').test(signature))
  ) {
    throw new Error('Expected one verified Android v2 and v3 signer')
  }
  const badging = execFileSync(join(tools, 'aapt'), ['dump', 'badging', apk], { encoding: 'utf8' })
  const config = JSON.parse(
    execFileSync('/usr/bin/unzip', ['-p', apk, 'assets/app.config'], { encoding: 'utf8' })
  )
  if (
    !badging.startsWith(
      `package: name='com.mygorca.app' versionCode='${candidate.androidVersionCode}' versionName='${candidate.androidVersion}'`
    ) ||
    config.android.package !== 'com.mygorca.app' ||
    config.android.versionCode !== candidate.androidVersionCode ||
    config.version !== candidate.androidVersion ||
    config.extra.mygorca !== true ||
    (config.extra.mygorcaAndroidUpdateUrl ?? null) !== candidate.androidUpdateUrl ||
    config.extra.mygorcaPush !== candidate.androidPush ||
    digest(apk) !== sha256
  ) {
    throw new Error('Android package does not match the candidate')
  }
  return { name: basename(apk), bytes: stat.size, sha256, certificateSha256: certificates[0][1] }
}

export function reviewedArtifacts(root, candidate, inputId) {
  const build = join(root, 'mygo-desktop/build')
  const receipt = JSON.parse(readFileSync(join(build, 'signed-candidate.json'), 'utf8'))
  const desktop = desktopReceipt(build, inputId, candidate.shell, candidate.trust.signingIdentity)
  if (JSON.stringify(receipt) !== JSON.stringify(desktop)) {
    throw new Error('Signed output or build inputs changed since packaging')
  }
  return { desktop, android: androidReceipt(candidate) }
}
