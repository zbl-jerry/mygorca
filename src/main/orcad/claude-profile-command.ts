import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { normalizeProxyUrl } from '#shared/network/network-proxy'
import { readProfileStateDomain } from '../persistence/profile-state/documents/profile-state-domain-reader'
import { spawnProcess } from '@orca/process-host'
import { once } from 'node:events'
import { join } from 'node:path'
import { ClaudeEnvProfiles } from '../claude/claude-env-profiles'
import { validateManagedClaudeEnv } from '../claude/structured/launch/claude-profile-spawn'
import { resolveClaudeCommand } from '../codex-cli/command'
import { readProfileIndex } from '../orca-profiles/profile-index-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getOrcaProfileStateDatabaseFile
} from '../orca-profiles/profile-storage-paths'
import {
  acquireProfileStateRuntimeAdmission,
  type ProfileStateRuntimeAdmission
} from '../persistence/profile-state/access/profile-state-access'
import { createOrcadSecretStore } from './credentials/orcad-secret-store'
import { orcadCredentialRoot } from './credentials/orcad-plaintext-credential-migration'
import { resolveUserDataPath } from './host-runtime/orcad-app-paths'

export async function runClaudeProfileCommand(): Promise<void> {
  const userDataPath = resolveUserDataPath()
  const admission = acquireProfileStateRuntimeAdmission(userDataPath)
  try {
    await runAdmittedCommand(userDataPath, admission)
  } finally {
    admission.release()
  }
}

async function runAdmittedCommand(
  userDataPath: string,
  admission: ProfileStateRuntimeAdmission
): Promise<void> {
  const active = readProfileIndex(getOrcaProfileIndexPath(userDataPath))?.activeProfileId
  if (!active) {
    throw new Error('Initialize orcad before managing Claude profiles')
  }
  admission.assertActive()
  const store = createOrcadSecretStore()
  await store.prepare({ keyDir: orcadCredentialRoot(), userDataPath })
  const profiles = new ClaudeEnvProfiles(
    join(getOrcaProfileDirectory(active, userDataPath), 'claude-env-routes.json'),
    store
  )
  if (process.argv[2] === '--claude-profile-run') {
    const [, , , id, automationId, runId] = process.argv
    const env = { ...process.env }
    validateManagedClaudeEnv(env)
    const managed = id === '--automation'
    if (
      !id ||
      (managed
        ? !automationId || !runId || process.argv.length !== 6
        : process.argv.length !== 4 &&
          !(process.argv.length === 5 && /^[1-9]\d*$/.test(automationId)))
    ) {
      throw new Error('Specify a Claude profile ID')
    }
    const selected = managed ? profiles.checkTerminalRun(automationId, runId) : id
    const providerId = await profiles.startTerminal(
      managed ? { automationId, runId } : id,
      env,
      { settings: await readHostProxy(active, userDataPath) },
      !managed && automationId ? Number(automationId) : undefined
    )
    admission.assertActive()
    const executable = resolveClaudeCommand({ pathEnv: env.PATH })
    const overlayKey = `terminal:${providerId}`
    const settingsPath = profiles.writeSettingsOverlay(overlayKey, env)
    let status: number | null | undefined
    try {
      const child = spawnProcess({
        program: executable,
        args: ['--settings', settingsPath, '--session-id', providerId],
        env,
        stdio: 'inherit'
      })
      const release = child.pid
        ? profiles.track(`terminal:${providerId}`, selected, child.pid)
        : undefined
      try {
        ;[status] = await once(child, 'exit')
      } finally {
        release?.()
      }
    } finally {
      profiles.removeOverlay(overlayKey)
    }
    process.exitCode = status ?? 1
    return
  }
  if (process.argv.length !== 3) {
    throw new Error('Send profile JSON via stdin only')
  }
  if (process.stdin.isTTY) {
    throw new Error('Pipe a JSON command without credentials via stdin')
  }
  let raw = ''
  for await (const chunk of process.stdin) {
    raw += chunk
    if (raw.length > 65536) {
      throw new Error('Profile command too large')
    }
  }
  let request
  try {
    request = JSON.parse(raw)
  } catch {
    throw new Error('Invalid profile command')
  }
  admission.assertActive()
  const result =
    request?.op === 'list' && Object.keys(request).length === 1
      ? await profiles.list()
      : await profiles.edit(request)
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

const proxySettings = lazyZodSchema(() =>
  z.object({
    hostProxyMode: z.enum(['system', 'manual', 'disabled']).optional(),
    httpProxyUrl: z.string().nullish(),
    httpProxyBypassRules: z.string().nullish()
  })
)

async function readHostProxy(profileId: string, userDataPath: string) {
  const database = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
  const result = readProfileStateDomain(database, profileId, 'settings')
  const raw = result.kind === 'value' ? result.value : result.kind === 'missing' ? {} : undefined
  const settings = proxySettings.safeParse(raw)
  if (!settings.success) {
    throw new Error('Cannot read this profile’s host proxy settings')
  }
  const { hostProxyMode, httpProxyUrl } = settings.data
  if (hostProxyMode === 'disabled' || hostProxyMode === 'system' || !httpProxyUrl) {
    return settings.data
  }
  // Older profiles may still hold a plaintext URL until their next save.
  if (!normalizeProxyUrl(httpProxyUrl).ok) {
    try {
      const store = createOrcadSecretStore()
      await store.prepare({ keyDir: orcadCredentialRoot(), userDataPath })
      settings.data.httpProxyUrl = store.decryptString(Buffer.from(httpProxyUrl, 'base64'))
    } catch {
      throw new Error('Cannot unlock this profile’s host proxy settings')
    }
  }
  return { ...settings.data, hostProxyMode: 'manual' as const }
}
