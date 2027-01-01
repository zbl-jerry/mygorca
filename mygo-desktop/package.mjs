import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { localCertificate, prepareLocalSigner } from './local-signing.mjs'
import { enableManualStart } from './manual-start.mjs'
import { restrictUpdateDownloads, buildPolicy } from './build-update-policy.mjs'
import { desktopReceipt } from '../config/scripts/mygorca/signed-artifacts.mjs'

const source = import.meta.dirname
const localOutput = join(source, '../out/mygorca-macos')
const orcad = resolve(process.env.MYGORCA_HOST || join(source, '../out/mygorca-orcad'))
const web = resolve(process.env.MYGORCA_WEB || join(source, '../out/web'))
const flags = new Set([
  '--self-signed',
  '--init-key',
  '--signed-candidate',
  '--review',
  '--release'
])
for (const arg of process.argv.slice(2)) {
  if (!flags.has(arg)) {
    throw new Error(`Unknown packaging option ${arg}`)
  }
}
const release = process.argv.includes('--release')
const review = release || process.argv.includes('--review')
const signed = process.argv.includes('--signed-candidate')
const local = process.argv.includes('--self-signed')
const initKey = process.argv.includes('--init-key')
if ((local && (review || signed)) || (initKey && !local)) {
  throw new Error('Use --self-signed [--init-key] separately from Developer ID builds')
}
function stage(...args) {
  return execFileSync(
    process.execPath,
    [join(source, '../config/scripts/mygorca/stage.mjs'), '--check', ...args],
    {
      env: { ...process.env, MYGORCA_HOST: orcad, MYGORCA_WEB: web },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit']
    }
  ).trim()
}
if (review) {
  if (signed) {
    throw new Error('Review the existing signed candidate separately from building it')
  }
  console.log(stage(release ? '--release' : '--review'))
  process.exit(0)
}
const config = JSON.parse(readFileSync(join(source, 'mygo.json'), 'utf8'))
if (!existsSync(join(orcad, 'orcad')) || !existsSync(join(web, 'web-index.html'))) {
  throw new Error('Build orcad and renderer-web first')
}
accessSync(join(orcad, 'orca-socket-owner'), constants.X_OK)
const mode = signed ? 'developer-id' : local ? 'self-signed' : 'development'
const { version, trust, updates } = buildPolicy(mode, config.version, process.env)
const tag = trust.upstreamTag
const updateOrigin = updates ? new URL(updates.url).origin : ''
if (signed) {
  if (!process.env.MYGO_UPDATER_PRIVATE_KEY) {
    throw new Error('Missing MYGO_UPDATER_PRIVATE_KEY')
  }
  config.macos = {
    ...config.macos,
    notarize: { keychainProfile: process.env.MYGORCA_NOTARY_KEYCHAIN_PROFILE }
  }
  config.updates = updates
} else {
  delete config.updates
}
if (local || signed) {
  config.version = version
}
const inputId = signed ? stage('--developer-id', '--print-id') : null
if (local) {
  console.log(stage('--self-signed'))
  mkdirSync(localOutput, { recursive: true })
}
const work = mkdtempSync(join(local ? localOutput : tmpdir(), '.mygorca-bundle-'))
const out = join(local ? work : source, 'build')
try {
  const signLocal = local ? prepareLocalSigner(work, initKey, localOutput) : null
  for (const file of [
    'go.mod',
    'go.sum',
    'awake.go',
    'clipboard_darwin.go',
    'clipboard_other.go',
    'desktop_bridge.go',
    'desktop_notifications.go',
    'external_tools.go',
    'voice_config.go',
    'host.go',
    'main.go',
    'recovery.go',
    'restart.go',
    'titlebar.go',
    'menu.go',
    'tray.go',
    'tray_icon.png',
    'update_snapshot.go',
    'update_transport.go',
    'update_ui.go',
    'voice.go',
    'voice_darwin.go',
    'voice_other.go',
    'window_material.go'
  ]) {
    cpSync(join(source, file), join(work, file))
  }
  cpSync(resolve(source, config.macos.icon), join(work, 'AppIcon.icns'))
  config.macos.icon = 'AppIcon.icns'
  writeFileSync(join(work, 'mygo.json'), JSON.stringify(config))
  cpSync(orcad, join(work, 'resources/orcad-runtime'), { recursive: true, verbatimSymlinks: true })
  cpSync(
    join(source, '../resources/notification-sounds'),
    join(work, 'resources/notification-sounds'),
    { recursive: true }
  )
  cpSync(web, join(work, 'resources/renderer-web'), { recursive: true })
  cpSync(join(source, '../LICENSE'), join(work, 'resources/LICENSE'))
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: source,
    encoding: 'utf8'
  }).trim()
  const env = {
    ...process.env,
    MYGO_LDFLAGS: `-X main.updateOrigin=${updateOrigin} -X main.orcaUpstreamTag=${tag} -X main.commit=${commit} -X main.buildTime=${new Date().toISOString()}`
  }
  if (local && updates) {
    // MyGo's CLI would archive the ad-hoc bundle before our local signer runs.
    const leaf = localCertificate().fingerprint.replaceAll(':', '')
    const feed = `${updates.url}update-darwin-arm64.json`
    writeFileSync(join(work, 'resources/personal-update.json'), JSON.stringify(updates))
    env.GOFLAGS = `${env.GOFLAGS ?? ''} -tags=mygo_updates`.trim()
    env.MYGO_LDFLAGS +=
      ` -X main.personalLeaf=${leaf} -X main.personalKey=${updates.publicKey} -X main.personalFeed=${feed}` +
      ` -X github.com/egoist/mygo.packageUpdateFeed=${feed} -X github.com/egoist/mygo.packageUpdateKey=${updates.publicKey} -X github.com/egoist/mygo.packageUpdateTarget=darwin-arm64`
  }
  const cli = JSON.parse(
    execFileSync('go', ['mod', 'download', '-json', 'github.com/egoist/mygo'], {
      cwd: work,
      encoding: 'utf8'
    })
  )
  const tools = join(work, 'tools')
  cpSync(cli.Dir, tools, { recursive: true })
  execFileSync('/bin/chmod', ['-R', 'u+w', tools])
  enableManualStart(work, tools)
  // MyGo skips hidden directories, including the mandatory Claude plugin manifest.
  const resources = join(tools, 'cmd/mygo/resources.go')
  const patch = readFileSync(resources, 'utf8').replace(
    'return strings.HasPrefix(name, ".")',
    'return name != ".claude-plugin" && strings.HasPrefix(name, ".")'
  )
  writeFileSync(resources, patch)
  const downloader = join(tools, 'cmd/mygo/updates.go')
  writeFileSync(downloader, restrictUpdateDownloads(readFileSync(downloader, 'utf8'), updateOrigin))
  const pack = join(work, 'mygo')
  execFileSync('go', ['build', '-o', pack, './cmd/mygo'], {
    cwd: tools,
    stdio: 'inherit'
  })
  execFileSync(
    pack,
    [
      'build',
      '-platform',
      'darwin/arm64',
      '-o',
      out,
      ...(signed
        ? ['-sign', process.env.MYGORCA_SIGN_IDENTITY]
        : ['-skip-dmg', '-skip-notarize', '-sign', '-'])
    ],
    { cwd: work, env, stdio: 'inherit' }
  )
  const dir = join(out, 'darwin-arm64')
  signLocal?.(join(dir, `${config.name}.app`), config)
  if (signed) {
    if (!/^[a-f0-9]{64}$/.test(inputId) || stage('--developer-id', '--print-id') !== inputId) {
      throw new Error('Build inputs changed during signing')
    }
    const receipt = desktopReceipt(out, inputId, version, process.env.MYGORCA_SIGN_IDENTITY)
    writeFileSync(join(out, 'signed-candidate.json'), `${JSON.stringify(receipt, null, 2)}\n`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
