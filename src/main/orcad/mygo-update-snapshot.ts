import { createHash } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync
} from 'node:fs'
import { createInterface } from 'node:readline'
import { join, dirname, isAbsolute, sep } from 'node:path'
import { copyFile, open } from 'node:fs/promises'
import {
  durableWriteTempPath,
  renameDurable,
  syncDirectory,
  writeFileDurableSync
} from '../filesystem/durable-file-write'
import { ORCAD_SNAPSHOT_MEMBERS } from '../managed-server/host-state/orcad-state-snapshot-members'

const ORCAD_SNAPSHOT_EXCLUDED = ['daemon', 'logs'] as const
import { normalizeProfileIndex } from '../orca-profiles/profile-index-schema'
import {
  acquireProfileStateMaintenance,
  type ProfileStateMaintenance
} from '../persistence/profile-state/access/profile-state-access'
import { writeProfileStateBackup } from '../persistence/profile-state/backup/profile-state-backup-job'
import { PROFILE_STATE_DATABASE_SCHEMA_VERSION } from '../persistence/profile-state/database/profile-state-database-schema'

const attemptPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const refused = () => new Error('Mygorca could not verify the offline profile snapshot')

function privateDirectory(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) {
    throw refused()
  }
}

function regularFile(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1) {
    throw refused()
  }
}

async function digest(path: string): Promise<string> {
  regularFile(path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function members(root: string): string[] {
  const files: string[] = []
  function visit(relative: string): void {
    const path = join(root, relative)
    if (lstatSync(path).isDirectory()) {
      for (const nested of readdirSync(path)) {
        if (!ORCAD_SNAPSHOT_EXCLUDED.some((name) => name === nested)) {
          visit(join(relative, nested))
        }
      }
    } else {
      regularFile(path)
      files.push(relative)
    }
  }
  const names = readdirSync(root)
  for (const name of ORCAD_SNAPSHOT_MEMBERS) {
    if (names.includes(name)) {
      visit(name)
    }
  }
  return files.sort()
}

async function capture(
  root: string,
  stage: string,
  lock: ProfileStateMaintenance,
  from: string,
  to: string
): Promise<void> {
  const files = members(root)
  const indexData = JSON.parse(readFileSync(join(root, 'orca-profile-index.json'), 'utf8'))
  const index = normalizeProfileIndex(indexData)
  if (
    !index ||
    index.schemaVersion !== indexData.schemaVersion ||
    index.activeProfileId !== indexData.activeProfileId ||
    index.profiles.length !== indexData.profiles.length
  ) {
    throw refused()
  }
  const ids = new Set<string>()
  for (const { id } of index.profiles) {
    if (ids.has(id.toLowerCase()) || !files.includes(join('profiles', id, 'profile-state.db'))) {
      throw refused()
    }
    ids.add(id.toLowerCase())
  }
  const hashes: Record<string, string> = Object.create(null)
  for (const relative of files) {
    lock.assertActive()
    const path = join(root, relative)
    const target = join(stage, relative)
    const [area, id, filename, ...rest] = relative.split(sep)
    const profileFile = area === 'profiles' && id && filename && !rest.length
    if (profileFile && /^profile-state\.db-(wal|shm|journal)$/.test(filename)) {
      if (!files.includes(join(area, id, 'profile-state.db'))) {
        throw refused()
      }
      continue
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    if (profileFile && filename === 'profile-state.db') {
      lock.assertProfile(id, join(dirname(path), 'orca-data.json'), path)
      await writeProfileStateBackup({ databasePath: path, profileId: id, targetPath: target })
    } else {
      const before = await digest(path)
      await copyFile(path, target)
      const handle = await open(target, 'r+')
      try {
        await handle.chmod(0o600)
        await handle.sync()
      } finally {
        await handle.close()
      }
      hashes[relative] = await digest(target)
      if (before !== hashes[relative]) {
        throw refused()
      }
      continue
    }
    hashes[relative] = await digest(target)
  }
  const directories = new Set<string>()
  for (const file of files) {
    for (let dir = dirname(join(stage, file)); dir !== stage; dir = dirname(dir)) {
      directories.add(dir)
    }
  }
  for (const dir of [...directories].sort().toReversed()) {
    await syncDirectory(dir)
  }
  // Device authority stays live. The manifest binds to it without copying host keys or registries.
  const authority: Record<string, string> = {}
  for (const name of [
    'desktop-device.json',
    'orca-devices.json',
    'host-installation.json',
    'update-targets.json'
  ]) {
    authority[name] = await digest(join(root, name))
  }
  const file = join(stage, 'manifest.json')
  const manifest = {
    format: 1,
    from,
    to,
    profileSchema: index.schemaVersion,
    databaseSchema: PROFILE_STATE_DATABASE_SCHEMA_VERSION,
    authority,
    hashes
  }
  writeFileDurableSync(durableWriteTempPath(file), file, JSON.stringify(manifest), 0o600)
}

type InstallRecord = { id: string; manifestDigest: string }

async function checkSnapshot(
  root: string,
  version: string,
  record: InstallRecord
): Promise<Record<string, string>> {
  if (typeof record.id !== 'string' || !attemptPattern.test(record.id)) {
    throw refused()
  }
  const parent = join(root, 'update-snapshots')
  const path = join(parent, record.id)
  privateDirectory(parent)
  privateDirectory(path)
  const file = join(path, 'manifest.json')
  if ((await digest(file)) !== record.manifestDigest) {
    throw refused()
  }
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const files = members(path)
  if (
    manifest.format !== 1 ||
    manifest.to !== version ||
    !files.length ||
    files.length !== Object.keys(manifest.hashes).length ||
    (await digest(join(root, 'update-targets.json'))) !== manifest.authority['update-targets.json']
  ) {
    throw refused()
  }
  for (const name of files) {
    if ((await digest(join(path, name))) !== manifest.hashes[name]) {
      throw refused()
    }
  }
  return manifest.authority
}

export async function verifyInstalledSnapshot(root: string, version: string): Promise<void> {
  const path = join(root, 'update-install.json')
  regularFile(path)
  await checkSnapshot(root, version, JSON.parse(readFileSync(path, 'utf8')))
}

async function authorizeSwap(
  root: string,
  to: string,
  record: InstallRecord,
  lock: ProfileStateMaintenance
): Promise<void> {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const expect = async (command: string) => {
    if ((await lines.next()).value !== command) {
      throw refused()
    }
    lock.assertActive()
  }
  const guard = setInterval(() => {
    try {
      lock.assertActive()
    } catch {
      process.exit(1)
    }
  }, 1000)
  const timeout = setTimeout(() => process.exit(1), 20 * 60 * 1000)
  try {
    writeSync(1, 'MYGORCA_SNAPSHOT_READY\n')
    await expect('ARM')
    await expect('SWAP')
    const authority = await checkSnapshot(root, to, record)
    for (const name of ['desktop-device.json', 'orca-devices.json', 'host-installation.json']) {
      if ((await digest(join(root, name))) !== authority[name]) {
        throw refused()
      }
    }
    lock.assertActive()
    const path = join(root, 'update-install.json')
    writeFileDurableSync(durableWriteTempPath(path), path, JSON.stringify(record), 0o600)
    writeSync(1, 'MYGORCA_SWAP_READY\n')
    await expect('RELEASE')
  } finally {
    clearTimeout(timeout)
    clearInterval(guard)
  }
}

export async function holdUpdateSnapshot(): Promise<void> {
  const root = process.env.ORCA_USER_DATA
  const [, , , from, to] = process.argv
  if (
    !root ||
    !isAbsolute(root) ||
    process.argv.length !== 5 ||
    process.stdin.isTTY ||
    ![from, to].every((v) => /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(v))
  ) {
    throw refused()
  }
  privateDirectory(root)
  const lock = acquireProfileStateMaintenance(root)
  try {
    const receipt = join(root, 'update-targets.json')
    regularFile(receipt)
    const saved = JSON.parse(readFileSync(receipt, 'utf8'))
    if (saved.version !== to || !/^[0-9a-f]{64}$/.test(saved.digest)) {
      throw refused()
    }
    const parent = join(root, 'update-snapshots')
    mkdirSync(parent, { recursive: true, mode: 0o700 })
    privateDirectory(parent)
    const id = saved.attempt
    if (typeof id !== 'string' || !attemptPattern.test(id) || readdirSync(parent).includes(id)) {
      throw refused()
    }
    const stage = mkdtempSync(join(parent, '.pending-'))
    try {
      await capture(root, stage, lock, from, to)
      lock.assertActive()
      await renameDurable(stage, join(parent, id))
    } finally {
      rmSync(stage, { force: true, recursive: true })
    }
    lock.assertActive()
    const manifestDigest = await digest(join(parent, id, 'manifest.json'))
    await authorizeSwap(root, to, { id, manifestDigest }, lock)
  } finally {
    lock.release()
  }
  writeSync(1, 'MYGORCA_RELEASED\n')
}
