import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'

const root = resolve(import.meta.dirname, '../../..')
function git(...args) {
  const result = runProcessSync({
    program: 'git',
    args: ['--no-replace-objects', ...args],
    cwd: root
  })
  if (result.code !== 0) {
    throw new Error(`git ${args[0]} failed. Check that both revisions are available locally.`)
  }
  return result.stdout
}

function commit(ref) {
  const tag = ref.startsWith('refs/tags/')
  if (!tag && !/^[a-f0-9]{40}$/.test(ref)) {
    throw new Error('Expected a full commit SHA or refs/tags/<name>')
  }
  if (tag) {
    git('check-ref-format', ref)
  }
  const object = tag ? git('show-ref', '--verify', '--hash', ref).trim() : ref
  const sha = git('rev-parse', '--verify', `${object}^{commit}`).trim()
  if (!/^[a-f0-9]{40}$/.test(sha) || (!tag && sha !== ref)) {
    throw new Error('Invalid commit')
  }
  return sha
}

const revisions = process.argv.slice(2)
if (revisions.length !== 2) {
  throw new Error('Usage: node upstream-changes.mjs <previous> <candidate>')
}
const [previous, candidate] = revisions.map(commit)
const registry = readFileSync(join(root, 'docs/self-hosted/seams.md'), 'utf8')
const rows = registry
  .split(/\r?\n/)
  .map((line) => line.trimStart())
  .filter((line) => line.startsWith('|'))
  .slice(2)
if (!rows.length) {
  throw new Error('Missing integration checks')
}
const seams = rows.map((row) => {
  const match = /^\|\s*`([^`]+)` · ([^|]+)\|/.exec(row)
  if (!match) {
    throw new Error('Invalid source and symbol in docs/self-hosted/seams.md')
  }
  return { path: match[1], symbols: match[2].trim() }
})

function diff(...args) {
  const output = git(
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-z',
    ...args,
    previous,
    candidate,
    '--'
  )
  return output ? output.slice(0, -1).split('\0') : []
}
const fields = diff('--name-status')
const changedFiles = []
for (let i = 0; i < fields.length; i += 2) {
  changedFiles.push({ status: fields[i], path: fields[i + 1] })
}
const paths = new Set(changedFiles.map((change) => change.path))
const affectedSeams = seams.filter((seam) => paths.has(seam.path))
const changedLines = (pattern) => diff('--name-only', `-G${pattern}`)
const entrypointCandidates = new Set(
  changedLines(
    'app[.]whenReady|registerRootComponent|createRoot[(]|func main[(]|require[.]main|import[.]meta[.]main|new Worker[(]'
  )
)
for (const { status, path } of changedFiles) {
  if (
    status === 'A' &&
    (path.startsWith('.github/workflows/') ||
      /(^|\/)(app|index|main|server|bootstrap|[^/]*(launch|startup|worker))[-.]/i.test(path))
  ) {
    entrypointCandidates.add(path)
  }
}

function reviewGroup(path) {
  if (/(^|\/)docs\/|\.mdx?$/i.test(path)) {
    return 'documentation'
  }
  if (/(^|\/)(__tests__|tests?|fixtures)\/|\.(test|spec)\./i.test(path)) {
    return 'test'
  }
  return 'needsReview'
}

const report = {
  previous,
  candidate,
  registrySha256: createHash('sha256').update(registry).digest('hex'),
  changedFiles,
  affectedSeams,
  entrypointCandidates: [...entrypointCandidates].sort(),
  endpointReferences: changedLines(
    String.raw`orca\\?[.]dev|posthog\\?[.]com|sentry\\?[.]io`.replace(
      /[a-z]/g,
      (c) => `[${c}${c.toUpperCase()}]`
    )
  ).map((path) => ({ path, group: reviewGroup(path) })),
  rpcAndCapabilities: changedLines('RpcMethod|rpc[.]|[Cc]apabilit|_CAPABILITY'),
  environment: changedLines(
    'process[.]env|import[.]meta[.]env|os[.](Getenv|LookupEnv)|ORCA_|MYGORCA_'
  ),
  outbound: changedLines('https?://|wss?://|fetch[(]|WebSocket[(]|http[.]NewRequest'),
  permissions: changedLines('uses-permission|UsageDescription|entitlements|[Pp]ermission'),
  nativeAssets: [...paths].filter((path) =>
    /(^|\/)(native|mygo-desktop)\/|\.framework\/|\.(node|dylib|dll|so|exe|aar|apk|jar|icns|ico|entitlements|plist|swift|m|mm|kt)$/i.test(
      path
    )
  )
}
console.log(JSON.stringify(report, null, 2))
