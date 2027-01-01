import { createHash } from 'node:crypto'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { readOrcadMobileWebAssetFilenames } from '../orcad-distribution/server-bundle/orcad-mobile-web-bundle.mjs'
import {
  isOrcadNativeBinaryArtifact,
  orcadStandaloneArtifactFilenames
} from '../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'

const root = resolve(import.meta.dirname, '../../..')
const host = resolve(process.env.MYGORCA_HOST || join(root, 'out/orcad-bun'))
const target = readFileSync(join(host, '.server-target'), 'utf8').trim()
const build = readFileSync(join(host, '.build-hash'), 'utf8').trim()
if (
  process.env.ORCA_SELF_HOSTED !== '1' ||
  !['darwin-arm64', 'linux-x64-glibc'].includes(target) ||
  !/^[a-f0-9]{16}$/.test(build)
) {
  throw new Error('Expected a self-hosted macOS arm64 or Linux amd64 build')
}
const files = new Set([
  ...orcadStandaloneArtifactFilenames(target, readOrcadMobileWebAssetFilenames(host), true),
  '.version',
  'daemon-relay-entry.js',
  ...(target === 'darwin-arm64' ? ['orca-socket-owner'] : [])
])
// Only copy regular files from the build manifest. Never include local account data or symlinks.
const pending = new Set(files)
for (const name of readdirSync(host, { recursive: true })) {
  const stat = lstatSync(join(host, name))
  if (stat.isDirectory()) {
    continue
  }
  if (!stat.isFile() || !pending.delete(name) || /[\n\r\\]/.test(name)) {
    throw new Error('Unexpected file in Mygorca host directory')
  }
  if ((isOrcadNativeBinaryArtifact(name) || name === 'orca-socket-owner') && !(stat.mode & 0o111)) {
    throw new Error(`Not executable ${String(name)}`)
  }
}
if (pending.size) {
  throw new Error('Missing Mygorca host artifacts')
}
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const output = join(root, 'out/mygorca-hosts')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, '.stage-'))
const name = `Mygorca-host-${target}-${build}`
const archive = `${name}.tar.gz`
try {
  const bundle = join(stage, name)
  const checks = []
  for (const file of [...files].sort()) {
    const destination = join(bundle, file)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(host, file), destination)
    checks.push(`${digest(destination)}  ${file}`)
  }
  for (const [source, file] of [
    ['LICENSE', 'LICENSE'],
    ['docs/self-hosted/host.md', 'README.md']
  ]) {
    const destination = join(bundle, file)
    copyFileSync(join(root, source), destination)
    checks.push(`${digest(destination)}  ${file}`)
  }
  writeFileSync(join(bundle, 'SHA256SUMS'), `${checks.join('\n')}\n`)
  const result = runProcessSync({
    program: '/usr/bin/tar',
    args: ['-czf', archive, name],
    cwd: stage,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    timeoutMs: 180000
  })
  if (result.code !== 0) {
    throw new Error(`Host archive creation failed ${result.stderr}`)
  }
  const checksum = `${digest(join(stage, archive))}  ${archive}\n`
  writeFileSync(join(stage, `${archive}.sha256`), checksum)
  renameSync(join(stage, archive), join(output, archive))
  renameSync(join(stage, `${archive}.sha256`), join(output, `${archive}.sha256`))
  console.log(`${archive} with ${checks.length} verified inputs`)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
