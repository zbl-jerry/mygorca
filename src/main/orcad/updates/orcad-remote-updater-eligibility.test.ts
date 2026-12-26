import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { orcadPendingActivationPath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  configureOrcadRemoteUpdaterForLaunch,
  writePendingOrcadActivationIntent
} from './orcad-remote-updater-eligibility'
import {
  checkRemoteServerUpdater,
  closeRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater,
  isRemoteServerUpdaterConfigured,
  resetRemoteServerUpdaterForTests
} from '../../runtime/hosts/management/remote-server-updater'

const roots: string[] = []
beforeEach(resetRemoteServerUpdaterForTests)
afterEach(async () => {
  vi.unstubAllEnvs()
  await closeRemoteServerUpdater()
  resetRemoteServerUpdaterForTests()
  while (roots.length > 0) {
    await rm(roots.pop()!, { recursive: true, force: true })
  }
})

async function basePackage(versionFile: string): Promise<{ installRoot: string; data: string }> {
  const root = await mkdtemp(join(tmpdir(), 'orcad-eligibility-'))
  roots.push(root)
  await mkdir(join(root, 'orca-server', 'bin'), { recursive: true })
  await mkdir(join(root, 'orca-server', 'orcad'))
  await writeFile(join(root, 'orca-server', 'bin', 'orca-ide'), '#!/bin/sh\n')
  await writeFile(join(root, 'orca-server', 'VERSION'), versionFile)
  return { installRoot: join(root, 'orca-server', 'orcad'), data: join(root, 'data') }
}

it('refuses upstream updates on a self-hosted server even when the supervisor can replace it', async () => {
  const { installRoot, data } = await basePackage(
    'orca 1.4.300\norcad 0.1.0+aaaaaaaaaaaa\ntarget linux-x64-glibc\nruntime standalone-bun\n'
  )
  const launch = () =>
    configureOrcadRemoteUpdaterForLaunch(
      { platform: 'linux', arch: 'x64', supervisorOwned: true, managed: false },
      { userDataPath: data, installRoot, getShutdownTrigger: () => null }
    )
  vi.stubEnv('ORCA_SELF_HOSTED', '1')
  expect(await launch()).toBe(false)
  expect(isRemoteServerUpdaterConfigured()).toBe(false)
  expect((await getRemoteServerUpdaterSnapshot('host')).support).toMatchObject({
    automatic: false,
    manualOnly: true,
    reason: 'manual-service-update-required'
  })
  await expect(checkRemoteServerUpdater('host', { targetTag: 'v1.4.301' })).rejects.toThrow(
    'remote_update_manual_required'
  )
  await expect(downloadRemoteServerUpdater('host')).rejects.toThrow('remote_update_manual_required')
  await expect(installRemoteServerUpdater('host', { expectedVersion: '1.4.301' })).rejects.toThrow(
    'remote_update_manual_required'
  )

  vi.stubEnv('ORCA_SELF_HOSTED', undefined)
  expect(await launch()).toBe(true)
  expect(isRemoteServerUpdaterConfigured()).toBe(true)
})

describe('writePendingOrcadActivationIntent', () => {
  const intent = {
    schemaVersion: 1,
    candidateVersion: '0.1.0+aaaaaaaaaaaa',
    candidateAppVersion: '1.4.301',
    buildHash: '0123456789abcdef',
    fromVersion: '1.4.300',
    requestedAt: '2026-01-01T00:00:00.000Z',
    incumbentPid: 4242
  } as const

  it('publishes nothing when the host stops while the request is being written', async () => {
    const { data } = await basePackage('orca 1.4.300\n')
    const stop = new AbortController()

    const writing = writePendingOrcadActivationIntent(data, intent, stop.signal)
    stop.abort(new Error('This server is stopping.'))

    await expect(writing).rejects.toThrow(/stopping/)
    expect(existsSync(orcadPendingActivationPath(data))).toBe(false)
    await expect(readdir(join(data, '.orca-remote'))).resolves.toEqual([])
  })

  it('withdraws the request when the stop lands after the publish check has answered', async () => {
    const { data } = await basePackage('orca 1.4.300\n')
    let reads = 0
    // Running at the publish check, stopped by the time the rename is done.
    const stop = {
      get aborted(): boolean {
        reads += 1
        return reads > 1
      },
      throwIfAborted(): void {
        if (reads > 1) {
          throw new Error('This server is stopping.')
        }
      }
    }

    await expect(writePendingOrcadActivationIntent(data, intent, stop)).rejects.toThrow(/stopping/)

    await expect(readdir(join(data, '.orca-remote'))).resolves.toEqual([])
  })
})
