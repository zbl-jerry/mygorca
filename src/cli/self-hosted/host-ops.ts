import { runProcessSync } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import { removeTreeKeepingLinkTargetsSync } from '#shared/file-write/windows-transient-lock-removal'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  optionalStringFlag,
  parseFlags,
  requireStringFlag,
  runHostInstallService
} from './host-service'
import {
  fetchSameOriginHttpsBytes,
  sha256Hex,
  verifyArchiveBundleContents,
  verifyExtractedChecksums,
  verifyHostArchiveSignature
} from './host-verify'

const ALLOWED_TARGETS = new Set(['darwin-arm64', 'linux-x64-glibc'])

function backupDataMetadata(dataDir: string, timestamp: string): string {
  const backupDir = join(dataDir, 'upgrade-backups', timestamp)
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  for (const name of [
    'orca.db',
    'orca.db-wal',
    'orca.db-shm',
    'claude-env-routes.json',
    'settings.json'
  ]) {
    const src = join(dataDir, name)
    if (existsSync(src) && lstatSync(src).isFile()) {
      copyFileSync(src, join(backupDir, name))
    }
  }
  return backupDir
}

async function runHostUpgrade(argv: string[]): Promise<void> {
  const flags = parseFlags(argv)
  if (flags.has('help')) {
    process.stdout.write(
      [
        'Usage: mygorca host upgrade --archive <path|https-url> --target <target> --build <16hex> --version <ver> --pin <64hex> --install-dir <dir> [options]',
        '',
        'Operator-triggered, Ed25519-verified upgrade for self-hosted headless orcad.',
        '',
        'Options:',
        '  --data-dir <dir>      Backup key host metadata/SQLite files before swapping binaries',
        '  --dry-run             Verify archive, Ed25519 signature, and checksums without modifying disk',
        '  --yes                 Confirm atomic directory swap after verification',
        '  --json                Output machine-readable JSON',
        ''
      ].join('\n')
    )
    return
  }

  const archiveInput = requireStringFlag(flags, 'archive')
  const target = requireStringFlag(flags, 'target')
  const build = requireStringFlag(flags, 'build')
  const version = requireStringFlag(flags, 'version')
  const pin = requireStringFlag(flags, 'pin')
  const installDir = resolve(requireStringFlag(flags, 'install-dir'))
  const dataDir = optionalStringFlag(flags, 'data-dir')
  const dryRun = flags.has('dry-run')
  const confirmed = flags.has('yes')
  const json = flags.has('json')

  if (!ALLOWED_TARGETS.has(target)) {
    throw new Error(`Unsupported host target: ${target}`)
  }
  if (!/^[a-f0-9]{16}$/.test(build)) {
    throw new Error('Expected 16-char lowercase hex --build')
  }
  if (!/^\d+(?:\.\d+){2,3}$/.test(version)) {
    throw new Error('Expected 3- or 4-part numeric --version')
  }
  if (!/^[a-f0-9]{64}$/.test(pin)) {
    throw new Error('Expected 64-char lowercase hex Ed25519 SPKI SHA-256 --pin')
  }

  const bundleName = `Mygorca-host-${target}-${build}`
  const expectedArchiveName = `${bundleName}.tar.gz`

  let archiveData: Buffer
  let sigRaw: string
  if (/^https:\/\//i.test(archiveInput)) {
    const archiveName = basename(new URL(archiveInput).pathname)
    if (archiveName !== expectedArchiveName) {
      throw new Error(`Expected archive filename ${expectedArchiveName}`)
    }
    archiveData = await fetchSameOriginHttpsBytes(archiveInput)
    sigRaw = (await fetchSameOriginHttpsBytes(`${archiveInput}.sig.json`)).toString('utf8')
  } else {
    const localPath = resolve(archiveInput)
    if (basename(localPath) !== expectedArchiveName || !lstatSync(localPath).isFile()) {
      throw new Error(`Expected local archive file ${expectedArchiveName}`)
    }
    archiveData = readFileSync(localPath)
    sigRaw = readFileSync(`${localPath}.sig.json`, 'utf8')
  }

  const metadata = {
    archive: expectedArchiveName,
    target,
    build,
    version,
    sha256: sha256Hex(archiveData),
    bytes: archiveData.length
  }
  verifyHostArchiveSignature(metadata, sigRaw, pin)
  await verifyArchiveBundleContents(archiveData, bundleName, target, build)

  const stageParent =
    dryRun || !confirmed
      ? mkdtempSync(join(tmpdir(), 'mygorca-host-upgrade-'))
      : (mkdirSync(dirname(installDir), { recursive: true }),
        mkdtempSync(join(dirname(installDir), '.mygorca-host-upgrade-')))
  try {
    const archiveTmp = join(stageParent, expectedArchiveName)
    writeFileSync(archiveTmp, archiveData, { mode: 0o600 })
    const extract = runProcessSync({
      program: '/usr/bin/tar',
      args: ['-xzf', archiveTmp, '-C', stageParent],
      env: { PATH: '/usr/bin:/bin' },
      timeoutMs: 60000
    })
    if (extract.timedOut) {
      throw new Error('Timed out extracting host archive')
    }
    if (extract.code !== 0) {
      throw new Error(extract.stderr.trim() || 'Failed to extract host archive')
    }
    const extractedDir = join(stageParent, bundleName)
    verifyExtractedChecksums(extractedDir)

    if (dryRun) {
      const result = { ok: true, dryRun: true, verified: true, metadata, installDir }
      if (json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      } else {
        process.stdout.write(
          `[dry-run] Verified ${expectedArchiveName} (v${version}, build ${build}, pin ${pin.slice(0, 12)}…)\n`
        )
      }
      return
    }

    if (!confirmed) {
      throw new Error(
        'Verification succeeded. Re-run with --yes (after stopping the running host) to swap install-dir.'
      )
    }

    const timestamp = new Date().toISOString().replaceAll(':', '').replaceAll('.', '')
    const backupDir = dataDir ? backupDataMetadata(resolve(dataDir), timestamp) : null

    const stagedTarget = `${installDir}.next-${timestamp}`
    const previousDir = `${installDir}.previous-${timestamp}`
    renameSync(extractedDir, stagedTarget)

    const hadExisting = existsSync(installDir)
    let movedExisting = false
    let swappedIn = false
    try {
      if (hadExisting) {
        renameSync(installDir, previousDir)
        movedExisting = true
      }
      renameSync(stagedTarget, installDir)
      swappedIn = true
      const smoke = runProcessSync({
        program: join(installDir, 'orcad'),
        args: ['--version'],
        timeoutMs: 15000,
        env: { ...process.env, ORCA_SELF_HOSTED: '1', ORCA_BACKGROUND_LAUNCH: '1' }
      })
      if (smoke.timedOut || smoke.code !== 0) {
        throw new Error(
          smoke.timedOut
            ? 'Timed out verifying upgraded orcad'
            : smoke.stderr.trim() || `orcad --version exited with code ${smoke.code ?? 'unknown'}`
        )
      }
    } catch (error) {
      if (swappedIn && existsSync(installDir)) {
        removeTreeKeepingLinkTargetsSync(installDir)
      }
      if (movedExisting && existsSync(previousDir)) {
        renameSync(previousDir, installDir)
      }
      if (existsSync(stagedTarget)) {
        removeTreeKeepingLinkTargetsSync(stagedTarget)
      }
      throw new Error(
        `Upgrade smoke test failed and previous host was restored: ${errorMessage(error)}`
      )
    }

    const result = {
      ok: true,
      upgraded: true,
      installDir,
      previousDir: hadExisting ? previousDir : null,
      backupDir,
      metadata
    }
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else {
      process.stdout.write(`Upgraded host at ${installDir} to v${version} (${build}).\n`)
      if (hadExisting) {
        process.stdout.write(`Previous installation kept at ${previousDir}\n`)
      }
      if (backupDir) {
        process.stdout.write(`Data metadata backup saved at ${backupDir}\n`)
      }
    }
  } finally {
    removeTreeKeepingLinkTargetsSync(stageParent)
  }
}

export async function runHostCommand(argv: string[]): Promise<void> {
  const sub = argv[0]
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    process.stdout.write(
      [
        'Usage: mygorca host <upgrade|install-service> [options]',
        '',
        'Self-hosted headless orcad operator commands:',
        '  upgrade            Verify Ed25519 signature and atomically upgrade headless orcad',
        '  install-service    Generate or install hardened systemd/launchd service configuration',
        ''
      ].join('\n')
    )
    return
  }
  if (sub === 'upgrade') {
    await runHostUpgrade(argv.slice(1))
    return
  }
  if (sub === 'install-service') {
    await runHostInstallService(argv.slice(1))
    return
  }
  process.stderr.write(`Unknown host subcommand: ${sub}\n`)
  process.exitCode = 1
}
