import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [work, revision, file] = process.argv.slice(2)
const source = join(work, 'source')
const base = join(source, 'config/scripts/orcad-distribution/server-bundle')
const {
  buildOrcadEntry,
  ORCAD_EXTERNAL_MODULES,
  ORCAD_PRODUCTION_DEFINES,
  ORCAD_SELF_HOSTED_BANNER
} = await import(join(base, 'orcad-entry-build.mjs'))
const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
const bun = execFileSync('which', ['bun'], { encoding: 'utf8' }).trim()
assert.equal(execFileSync(bun, ['-v'], { encoding: 'utf8' }).trim(), pkg.devDependencies.bun)
const variants = ['compiled', 'node', 'bun']
const folder = (kind, rev) => join(work, kind, rev, 'Contents/Resources/orcad-runtime')
const sqlite = 'out/mygorca-libs/darwin-arm64/orcad.libsqlite3.dylib'
for (const rev of ['old', 'new']) {
  if (rev === 'new') {
    writeFileSync(join(source, file), execFileSync('git', ['show', `${revision}:${file}`]))
  }
  for (const kind of variants) {
    const dir = folder(kind, rev)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    const compiled = kind === 'compiled'
    const exe = join(dir, compiled ? 'orcad' : `bin/${kind}`)
    const js = join(dir, 'index.js')
    if (!compiled) {
      copyFileSync(kind === 'node' ? process.execPath : bun, exe)
    }
    if (kind === 'node') {
      await buildOrcadEntry(js)
    } else {
      copyFileSync(sqlite, `${exe}.libsqlite3.dylib`)
      const defines = {
        __ORCA_CLI_VERSION__: JSON.stringify(pkg.version),
        __ORCA_BUN_AOT__: 'false',
        ...ORCAD_PRODUCTION_DEFINES
      }
      execFileSync(
        bun,
        [
          'build',
          join(base, 'orcad-bun-entry.ts'),
          '--minify',
          '--banner',
          ORCAD_SELF_HOSTED_BANNER,
          ...(compiled
            ? ['--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig']
            : ['--target=bun']),
          ...Object.entries(defines).flatMap(([k, v]) => ['--define', `${k}=${v}`]),
          ...[...ORCAD_EXTERNAL_MODULES, 'cpu-features'].flatMap((m) => ['--external', m]),
          '--outfile',
          compiled ? exe : js
        ],
        { cwd: source, stdio: 'inherit' }
      )
    }
    console.log(rev, kind, statSync(exe).size, compiled ? 0 : statSync(js).size)
  }
}
const samples = { compiled: [], node: [], bun: [] }
for (let round = 0; round < 16; round++) {
  for (let i = 0; i < 3; i++) {
    const kind = variants[(i + round) % 3]
    const cwd = folder(kind, 'new')
    const args = kind === 'compiled' ? ['--version'] : ['index.js', '--version']
    const exe = join(cwd, kind === 'compiled' ? 'orcad' : `bin/${kind}`)
    const env = {
      HOME: join(work, 'home'),
      PATH: '/usr/bin:/bin',
      TMPDIR: work,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_SELF_HOSTED: '1'
    }
    const start = performance.now()
    const result = execFileSync(exe, args, { cwd, env, encoding: 'utf8', timeout: 30000 })
    const ms = performance.now() - start
    assert.equal(result.trim(), '0.1.0')
    if (round) {
      samples[kind].push(Number(ms.toFixed(2)))
    }
  }
}
console.log(JSON.stringify(samples))
for (const kind of variants) {
  console.log(kind, 'median ms', samples[kind].sort((a, b) => a - b)[7])
}
for (const kind of variants) {
  const cwd = join(work, kind)
  const result = JSON.parse(
    execFileSync(join(work, 'roundtrip'), ['old', 'new', '1.0.0', '1.0.1'], {
      cwd,
      encoding: 'utf8'
    })
  )
  for (const app of ['patched.app', 'restored.app']) {
    execFileSync('diff', ['-qr', 'new', app], { cwd })
    rmSync(join(cwd, app), { recursive: true })
  }
  console.log(kind, result)
}
