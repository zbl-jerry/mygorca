import { execFileSync, spawn } from 'node:child_process'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify
} from 'node:crypto'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const spki = (key) => key.export({ type: 'spki', format: 'der' })

function signingKey(init) {
  const base = join(homedir(), '.mygorca')
  const directory = join(base, 'host-signing')
  const path = join(directory, 'private.pem')
  if (init) {
    mkdirSync(base, { recursive: true, mode: 0o700 })
  }
  for (const location of [base, directory]) {
    if (init && location === directory) {
      mkdirSync(directory, { mode: 0o700 })
    }
    const stat = lstatSync(location)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
      throw new Error(`Expected private signing directory (0700) at ${location}`)
    }
  }
  if (init) {
    const { privateKey } = generateKeyPairSync('ed25519')
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      flag: 'wx',
      mode: 0o600
    })
  }
  const stat = lstatSync(path)
  if (
    !stat.isFile() ||
    stat.uid !== process.getuid() ||
    stat.nlink !== 1 ||
    (stat.mode & 0o777) !== 0o600
  ) {
    throw new Error('Expected private signing key (0600)')
  }
  const key = createPrivateKey(readFileSync(path))
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('Expected Ed25519 private key')
  }
  return key
}

async function checkBundle(data, name, target, build) {
  for (const [file, expected] of [
    ['.server-target', target],
    ['.build-hash', build]
  ]) {
    const content = execFileSync('/usr/bin/tar', ['-xzOf', '-', `${name}/${file}`], {
      input: data,
      encoding: 'utf8',
      maxBuffer: 4096,
      timeout: 60000,
      env: { PATH: '/usr/bin:/bin' }
    })
    if (content !== `${expected}\n`) {
      throw new Error(`Unexpected archive ${file}`)
    }
  }
  const tar = spawn('/usr/bin/tar', ['-xzOf', '-', `${name}/orcad`], {
    env: { PATH: '/usr/bin:/bin' },
    timeout: 60000,
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const hash = createHash('sha256')
  let size = 0
  const [[code]] = await Promise.all([
    once(tar, 'close'),
    pipeline([data], tar.stdin),
    pipeline(tar.stdout, async (chunks) => {
      for await (const chunk of chunks) {
        size += chunk.length
        hash.update(chunk)
      }
    })
  ])
  if (code !== 0 || !size || hash.digest('hex').slice(0, 16) !== build) {
    throw new Error('Missing or mismatched orcad executable')
  }
}

function envelope(metadata, key, signature) {
  const der = spki(key)
  return `${JSON.stringify({ ...metadata, fingerprint: sha256(der), publicKey: der.toString('base64'), signature }, null, 2)}\n`
}

export function verifyHostSignature(metadata, raw, pin) {
  const payload = Buffer.from(JSON.stringify(metadata))
  const { publicKey, signature } = JSON.parse(raw)
  const key = createPublicKey({
    key: Buffer.from(publicKey, 'base64'),
    type: 'spki',
    format: 'der'
  })
  const bytes = Buffer.from(signature, 'base64')
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    sha256(spki(key)) !== pin ||
    envelope(metadata, key, bytes.toString('base64')) !== raw ||
    !verify(null, payload, key, bytes)
  ) {
    throw new Error('Host signature, signing identity or release metadata mismatch')
  }
}

async function main([command, path, target, build, version, pin, ...extra]) {
  if (!['linux', 'darwin'].includes(process.platform)) {
    throw new Error('Use a Linux or macOS verifier')
  }
  if (command === 'init' && path === undefined) {
    console.log(sha256(spki(createPublicKey(signingKey(true)))))
    return
  }
  const signing = command === 'sign'
  if (
    extra.length ||
    (signing ? pin !== undefined : command !== 'verify' || !/^[a-f0-9]{64}$/.test(pin)) ||
    !['darwin-arm64', 'linux-x64-glibc'].includes(target) ||
    !/^[a-f0-9]{16}$/.test(build) ||
    !/^\d+(?:\.\d+){2,3}$/.test(version)
  ) {
    throw new Error(
      'Expected init | sign ARCHIVE TARGET BUILD VERSION | verify ARCHIVE TARGET BUILD VERSION FINGERPRINT'
    )
  }
  const name = `Mygorca-host-${target}-${build}`
  const archive = basename(path)
  if (archive !== `${name}.tar.gz` || !lstatSync(path).isFile()) {
    throw new Error('Unexpected host archive')
  }
  const sidecar = `${path}.sig.json`
  const data = readFileSync(path)
  const metadata = { archive, target, build, version, sha256: sha256(data), bytes: data.length }
  if (signing) {
    await checkBundle(data, name, target, build)
    const key = signingKey(false)
    const signature = sign(null, Buffer.from(JSON.stringify(metadata)), key).toString('base64')
    writeFileSync(sidecar, envelope(metadata, createPublicKey(key), signature), { flag: 'wx' })
    return
  }
  const stat = lstatSync(sidecar)
  if (!stat.isFile() || stat.size > 4096) {
    throw new Error('Unexpected signature file')
  }
  verifyHostSignature(metadata, readFileSync(sidecar, 'utf8'), pin)
  await checkBundle(data, name, target, build)
  console.log(`Verified ${archive} ${version} ${metadata.sha256}`)
}

if (import.meta.main === undefined) {
  throw new Error('Node.js 24.2 or later required')
}
if (import.meta.main) {
  await main(process.argv.slice(2))
}
