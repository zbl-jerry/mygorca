import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { computeOrcadFullVersion } from '../config/scripts/orcad-distribution/server-bundle/orcad-artifact-version.mjs'
import {
  ORCAD_STARTUP_PREFLIGHT_FLAG,
  ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  parseOrcadProfilePreflight
} from '../src/shared/remote-runtime/orcad-distribution/orcad-profile-preflight.ts'
import { orcadStandaloneTargetNativeArtifacts } from '../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'

const home = join(homedir(), '.mygorca')
const keys = join(home, 'macos')
const password = join(keys, 'release.pass')
const bundle = join(keys, 'release.p12')
const pem = join(keys, 'release.pem')

function initialize() {
  mkdirSync(keys, { mode: 0o700 })
  const key = join(keys, 'private.pem')
  const mask = process.umask(0o077)
  try {
    writeFileSync(password, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx' })
    execFileSync(
      '/usr/bin/openssl',
      [
        'req',
        '-batch',
        '-newkey',
        'rsa:3072',
        '-sha256',
        '-days',
        '7300',
        '-x509',
        '-subj',
        '/CN=Mygorca Local Code Signing',
        '-addext',
        'basicConstraints=critical,CA:FALSE',
        '-addext',
        'extendedKeyUsage=critical,codeSigning',
        '-addext',
        'keyUsage=critical,digitalSignature',
        '-out',
        pem,
        '-keyout',
        key,
        '-passout',
        `file:${password}`
      ],
      { stdio: 'pipe' }
    )
    execFileSync(
      '/usr/bin/openssl',
      [
        'pkcs12',
        '-export',
        '-in',
        pem,
        '-inkey',
        key,
        '-passin',
        `file:${password}`,
        '-passout',
        'stdin',
        '-out',
        bundle
      ],
      { input: readFileSync(password) }
    )
  } finally {
    process.umask(mask)
    rmSync(key, { force: true })
  }
}

export function checkPrivate(path, directory = false) {
  const info = lstatSync(path)
  if (
    info.uid !== process.getuid() ||
    info.mode & 0o077 ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
  ) {
    throw new Error(`Expected private, owner-only signing material at ${path}`)
  }
}

function buildHash(orcad) {
  return createHash('sha256')
    .update(readFileSync(join(orcad, 'orcad')))
    .digest('hex')
    .slice(0, 16)
}

function hostIdentity(orcad) {
  return {
    orcadBuildHash: buildHash(orcad),
    orcadVersion: computeOrcadFullVersion(orcad, {
      target: 'darwin-arm64',
      standalone: true,
      selfHosted: true
    })
  }
}

function signHost(orcad, identifier, sign, work) {
  const hash = join(orcad, '.build-hash')
  const version = join(orcad, '.version')
  const original = hostIdentity(orcad)
  if (
    original.orcadBuildHash !== readFileSync(hash, 'utf8').trim() ||
    original.orcadVersion !== readFileSync(version, 'utf8').trim()
  ) {
    throw new Error('Staged host does not match the input build')
  }
  for (const name of [
    ...orcadStandaloneTargetNativeArtifacts('darwin-arm64'),
    'orca-socket-owner'
  ]) {
    const path = join(orcad, name)
    const stat = lstatSync(path)
    if (!stat.isFile() || realpathSync(path) !== join(realpathSync(orcad), name)) {
      throw new Error(`Expected bundled binary ${name}`)
    }
    const mode = stat.mode & 0o777
    chmodSync(path, mode | 0o200)
    sign(path, `${identifier}.${basename(name)}`)
    chmodSync(path, mode)
  }
  // Startup authenticates the signed bytes, including the build hash inside the slot digest.
  writeFileSync(hash, `${buildHash(orcad)}\n`)
  const identity = hostIdentity(orcad)
  writeFileSync(version, `${identity.orcadVersion}\n`)
  const nonce = randomUUID()
  const profile = join(work, 'preflight')
  mkdirSync(profile, { mode: 0o700 })
  const response = execFileSync(join(orcad, 'orcad'), [ORCAD_STARTUP_PREFLIGHT_FLAG, nonce], {
    cwd: profile,
    env: {
      PATH: process.env.PATH,
      HOME: profile,
      TMPDIR: profile,
      ORCA_USER_DATA: profile,
      ORCA_USER_DATA_PATH: profile,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_SELF_HOSTED: '1'
    },
    timeout: ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    encoding: 'utf8'
  })
  parseOrcadProfilePreflight(
    response,
    nonce,
    { runtime: 'bun', runtimeVersion: '*' },
    identity.orcadVersion
  )
  return identity
}

export function prepareLocalSigner(work, init, output) {
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    Number.parseInt(
      execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }),
      10
    ) < 15
  ) {
    throw new Error('Self-sign on an Apple Silicon Mac with macOS 15 or newer')
  }
  const tool = join(work, 'local-sign')
  execFileSync(
    '/usr/bin/xcrun',
    [
      'clang',
      '-mmacosx-version-min=15.0',
      '-fobjc-arc',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-framework',
      'Security',
      '-framework',
      'Foundation',
      join(import.meta.dirname, 'signing/local.m'),
      '-o',
      tool
    ],
    { stdio: 'inherit' }
  )
  if (init) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
  }
  checkPrivate(home, true)
  if (realpathSync(home).startsWith(`${realpathSync(join(import.meta.dirname, '..'))}/`)) {
    throw new Error('Keep signing keys outside the source tree')
  }
  if (init) {
    initialize()
  }
  checkPrivate(keys, true)
  for (const file of [password, bundle, pem]) {
    checkPrivate(file)
  }
  const cert = localCertificate()
  function sign(path, identifier) {
    execFileSync(tool, [bundle, password, identifier, path], { stdio: 'inherit' })
    const requirement = `identifier "${identifier}" and certificate leaf = H"${cert.fingerprint.replaceAll(':', '')}"`
    execFileSync(
      '/usr/bin/codesign',
      [
        '--verify',
        '--all-architectures',
        '--strict',
        ...(path.endsWith('.app') ? ['--deep'] : []),
        `-R=${requirement}`,
        path
      ],
      { stdio: 'inherit' }
    )
    const prefix = join(work, `leaf-${identifier}-`)
    execFileSync('/usr/bin/codesign', ['-d', `--extract-certificates=${prefix}`, path], {
      stdio: 'pipe'
    })
    if (!readFileSync(`${prefix}0`).equals(cert.raw)) {
      throw new Error(`Unexpected signer for ${path}`)
    }
  }
  return (app, config) => {
    const orcad = join(app, 'Contents/Resources/orcad-runtime')
    const identity = signHost(orcad, config.identifier, sign, work)
    sign(app, config.identifier)
    const volume = join(work, 'volume')
    mkdirSync(volume)
    execFileSync('/usr/bin/ditto', [app, join(volume, basename(app))])
    symlinkSync('/Applications', join(volume, 'Applications'))
    const name = `${config.name}-${config.version}-arm64.dmg`
    const image = join(work, name)
    execFileSync(
      '/usr/bin/hdiutil',
      [
        'create',
        '-quiet',
        '-fs',
        'HFS+',
        '-format',
        'UDZO',
        '-volname',
        config.name,
        '-srcfolder',
        volume,
        image
      ],
      { stdio: 'inherit' }
    )
    sign(image, `${config.identifier}.dmg`)
    execFileSync('/usr/bin/hdiutil', ['verify', '-quiet', image], { stdio: 'inherit' })
    const manifest = {
      name,
      sha256: createHash('sha256').update(readFileSync(image)).digest('hex'),
      ...identity,
      signing: 'local-self-signed',
      certificateSha256: cert.fingerprint256,
      notarized: false
    }
    writeFileSync(join(work, `${name}.sha256`), `${manifest.sha256}  ${name}\n`)
    writeFileSync(join(work, `${name}.json`), `${JSON.stringify(manifest, null, 2)}\n`)
    const destination = join(output, basename(app))
    const previous = join(work, 'previous.app')
    if (existsSync(destination)) {
      renameSync(destination, previous)
    }
    try {
      renameSync(app, destination)
    } catch (error) {
      if (existsSync(previous)) {
        renameSync(previous, destination)
      }
      throw error
    }
    for (const file of [name, `${name}.sha256`, `${name}.json`]) {
      renameSync(join(work, file), join(output, file))
    }
    console.log('Local self-signed build verified', destination, manifest)
  }
}

export function localCertificate() {
  const cert = new X509Certificate(readFileSync(pem))
  if (
    cert.ca ||
    cert.issuer !== cert.subject ||
    !cert.verify(cert.publicKey) ||
    !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3') ||
    Date.now() < cert.validFromDate ||
    Date.now() >= cert.validToDate
  ) {
    throw new Error('Expected a valid local self-signed code signing certificate')
  }
  return cert
}
