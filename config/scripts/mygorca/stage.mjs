import { sourceProtocols, sourceRpcPolicy } from './source-protocols.mjs'
import { buildPolicy } from '../../../mygo-desktop/build-update-policy.mjs'
import mobileConfig from '../../../mobile/app.config.js'
import { assessCandidate } from './acceptance.mjs'
import { digest, inventory, reviewedArtifacts } from './signed-artifacts.mjs'
import {
  accessSync,
  constants as fileMode,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { readOrcadMobileWebAssetFilenames } from '../orcad-distribution/server-bundle/orcad-mobile-web-bundle.mjs'
import {
  MYGORCA_OMITTED_ARTIFACTS,
  orcadStandaloneArtifactFilenames
} from '../../../src/shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts.ts'

const root = resolve(import.meta.dirname, '../../..')
const out = join(root, 'out/mygorca-verification')
const release = process.argv.includes('--release')
const review = release || process.argv.includes('--review')
const reviewFile = join(out, 'darwin-arm64.review.json')
if (review && process.platform === 'darwin') {
  rmSync(reviewFile, { force: true })
}
const host = resolve(process.env.MYGORCA_HOST || join(root, 'out/orcad-bun'))
const web = resolve(process.env.MYGORCA_WEB || join(root, 'out/web'))
const target = readFileSync(join(host, '.server-target'), 'utf8').trim()
const expected = process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64-glibc'
if (
  process.env.ORCA_SELF_HOSTED !== '1' ||
  target !== expected ||
  !target.startsWith(`${process.platform}-${process.arch}`)
) {
  throw new Error('Build the self-hosted orcad for the current target before staging')
}
if (target === 'darwin-arm64') {
  const owner = join(host, 'orca-socket-owner')
  if (!existsSync(owner) || !statSync(owner).isFile()) {
    throw new Error('Copy orca-socket-owner into the macOS host directory after building orcad')
  }
  accessSync(owner, fileMode.X_OK)
}
for (const file of orcadStandaloneArtifactFilenames(
  target,
  readOrcadMobileWebAssetFilenames(host),
  true
)) {
  if (!statSync(join(host, file)).isFile()) {
    throw new Error(`Missing runtime artifact ${file}`)
  }
}
for (const file of [...MYGORCA_OMITTED_ARTIFACTS, 'agent-browser', 'node_modules/agent-browser']) {
  if (existsSync(join(host, file))) {
    throw new Error(`Unexpected runtime artifact ${file}`)
  }
}
const sha = runProcessSync({ program: 'git', args: ['rev-parse', 'HEAD'], cwd: root }).stdout.trim()
if (!/^[a-f0-9]{40}$/.test(sha)) {
  throw new Error('Cannot resolve source SHA')
}
const status = runProcessSync({
  program: 'git',
  args: ['status', '--porcelain', '--untracked-files=normal'],
  cwd: root
})
if (status.code !== 0) {
  throw new Error('Cannot verify source state')
}
if (review && (target !== 'darwin-arm64' || process.argv.includes('--self-signed'))) {
  throw new Error('Formal review requires the signed macOS Developer ID candidate')
}
if (review && status.stdout.trim()) {
  throw new Error('Formal review requires a clean working tree')
}
const mode =
  review || process.argv.includes('--developer-id')
    ? 'developer-id'
    : process.argv.includes('--self-signed')
      ? 'self-signed'
      : 'development'
const config = JSON.parse(readFileSync(join(root, 'mygo-desktop/mygo.json'), 'utf8'))
const { version, trust } = buildPolicy(mode, config.version, process.env)
const mobile = mobileConfig({
  config: JSON.parse(readFileSync(join(root, 'mobile/app.json'), 'utf8')).expo
})
const candidate = {
  sha,
  workingTreeDirty: status.stdout.trim().length > 0,
  sourceVersion: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  orcadVersion: readFileSync(join(host, '.version'), 'utf8').trim(),
  orcadBuildHash: readFileSync(join(host, '.build-hash'), 'utf8').trim(),
  target,
  shell: version,
  trust,
  shellInputs: readdirSync(join(root, 'mygo-desktop'))
    .filter((name) => /(?:\.go|^go\.mod|^go\.sum|^mygo\.json|\.mjs)$/.test(name))
    .concat('signing/local.m', 'tray_icon.png', config.macos.icon, '../LICENSE')
    .concat(
      readdirSync(join(root, 'resources/notification-sounds')).map(
        (name) => `../resources/notification-sounds/${name}`
      )
    )
    .sort()
    .map((name) => ({ name, sha256: digest(resolve(root, 'mygo-desktop', name)) })),
  androidVersionCode: mobile.android.versionCode,
  androidVersion: mobile.version,
  androidUpdateUrl: mobile.extra.mygorcaAndroidUpdateUrl ?? null,
  androidPush: mobile.extra.mygorcaPush,
  protocols: sourceProtocols,
  rpcPolicy: sourceRpcPolicy,
  orcad: inventory(host),
  webIndex: digest(join(web, 'web-index.html')),
  web: inventory(web)
}
if (review) {
  candidate.signedArtifacts = reviewedArtifacts(
    root,
    candidate,
    assessCandidate(candidate).candidateId
  )
}
const manifest = {
  ...candidate,
  ...assessCandidate(candidate, review ? process.env.MYGORCA_ACCEPTANCE_DIR : undefined)
}
mkdirSync(out, { recursive: true })
writeFileSync(
  review ? reviewFile : join(out, `${target}.json`),
  `${JSON.stringify(manifest, null, 2)}\n`
)
console.log(
  process.argv.includes('--print-id')
    ? manifest.candidateId
    : `${target}: ${manifest.orcad.length} host and ${manifest.web.length} Web resources checked. ${manifest.releaseBlocked.length ? `Release blocked pending ${manifest.releaseBlocked.join(', ')}` : 'Reviewed reports present'}`
)
if (release && manifest.releaseBlocked.length) {
  throw new Error('Required candidate acceptance reports missing')
}
if (!review && !process.argv.includes('--check')) {
  const destination = join(root, 'mygo-desktop/resources')
  if (existsSync(destination)) {
    throw new Error('Move previous resources aside before staging a clean build')
  }
  const temp = mkdtempSync(join(root, 'mygo-desktop/.resources-'))
  try {
    cpSync(host, join(temp, 'orcad-runtime'), { recursive: true })
    cpSync(web, join(temp, 'renderer-web'), { recursive: true })
    renameSync(temp, destination)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
