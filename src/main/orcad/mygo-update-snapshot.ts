import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { join, dirname, isAbsolute, sep } from 'node:path'
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises'
import {
  durableWriteTempPath,
  renameDurable,
  syncDirectory,
  writeFileDurable,
  writeFileDurableIfCurrent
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

async function privateDirectory(path: string): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) {
    throw refused()
  }
}

async function regularFile(path: string): Promise<void> {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1) {
    throw refused()
  }
}

async function digest(path: string): Promise<string> {
  await regularFile(path)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function members(root: string): Promise<string[]> {
  const files: string[] = []
  async function visit(relative: string): Promise<void> {
    const path = join(root, relative)
    if ((await lstat(path)).isDirectory()) {
      for (const nested of await readdir(path)) {
        if (!ORCAD_SNAPSHOT_EXCLUDED.some((name) => name === nested)) {
          await visit(join(relative, nested))
        }
      }
    } else {
      await regularFile(path)
      files.push(relative)
    }
  }
  const names = await readdir(root)
  for (const name of ORCAD_SNAPSHOT_MEMBERS) {
    if (names.includes(name)) {
      await visit(name)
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
  const files = await members(root)
  const indexData = JSON.parse(await readFile(join(root, 'orca-profile-index.json'), 'utf8'))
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
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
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
  await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(manifest), 0o600)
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
  await privateDirectory(parent)
  await privateDirectory(path)
  const file = join(path, 'manifest.json')
  await regularFile(file)
  const contents = await readFile(file)
  if (createHash('sha256').update(contents).digest('hex') !== record.manifestDigest) {
    throw refused()
  }
  const manifest = JSON.parse(contents.toString('utf8'))
  const files = await members(path)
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
  await regularFile(path)
  await checkSnapshot(root, version, JSON.parse(await readFile(path, 'utf8')))
}

function sendHandshake(line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${line}\n`, (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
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
  // Maintenance has no revocation event while the installer is silent.
  const guard = setInterval(() => {
    try {
      lock.assertActive()
    } catch {
      process.exit(1)
    }
  }, 1000)
  const timeout = setTimeout(() => process.exit(1), 20 * 60 * 1000)
  try {
    lock.assertActive()
    await sendHandshake('MYGORCA_SNAPSHOT_READY')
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
    const published = await writeFileDurableIfCurrent(
      durableWriteTempPath(path),
      path,
      JSON.stringify(record),
      () => {
        lock.assertActive()
        return true
      },
      0o600
    )
    if (!published) {
      throw refused()
    }
    lock.assertActive()
    await sendHandshake('MYGORCA_SWAP_READY')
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
  await privateDirectory(root)
  const lock = acquireProfileStateMaintenance(root)
  try {
    const receipt = join(root, 'update-targets.json')
    await regularFile(receipt)
    const saved = JSON.parse(await readFile(receipt, 'utf8'))
    if (saved.version !== to || !/^[0-9a-f]{64}$/.test(saved.digest)) {
      throw refused()
    }
    const parent = join(root, 'update-snapshots')
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await privateDirectory(parent)
    const id = saved.attempt
    if (
      typeof id !== 'string' ||
      !attemptPattern.test(id) ||
      (await readdir(parent)).includes(id)
    ) {
      throw refused()
    }
    const stage = await mkdtemp(join(parent, '.pending-'))
    try {
      await capture(root, stage, lock, from, to)
      lock.assertActive()
      await renameDurable(stage, join(parent, id))
    } finally {
      await rm(stage, { force: true, recursive: true })
    }
    lock.assertActive()
    const manifestDigest = await digest(join(parent, id, 'manifest.json'))
    await authorizeSwap(root, to, { id, manifestDigest }, lock)
  } finally {
    lock.release()
  }
  await sendHandshake('MYGORCA_RELEASED')
}
