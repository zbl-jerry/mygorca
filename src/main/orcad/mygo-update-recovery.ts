import { createHash, randomUUID } from 'node:crypto'
import { verifyInstalledSnapshot } from './mygo-update-snapshot'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeDurableSecureJsonFile } from '#shared/secure-storage/secure-file'
import { spawnUnifiedPty } from '../pty/rust-pty-host/pty-backend'
import { mygoAccount } from './orcad-orca-account'
import { orcadServedProfileId } from '../claude/orcad-served-profile'
import { verifiedMygoDeviceId } from './mygo-device'
import { listRuntimeRelays, openRuntimeRelay, relayConnection } from './runtime-relay/desktop-hosts'

async function recoveryTargets(device: string, version: string) {
  const auth = mygoAccount().getAuthStatus()
  if (auth.activeProfileId !== orcadServedProfileId() || auth.state === 'reconnect-required') {
    throw new Error('Cannot establish the current profile')
  }
  const hosts = auth.state === 'connected' ? await listRuntimeRelays(device) : []
  const ids = hosts.map((host) => host.id).sort()
  const targets = ids.map((id) => {
    const connection = relayConnection(device, id)
    return [id, connection.pairedDeviceId, connection.hostPublicKeyB64]
  })
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        version,
        auth.activeProfileId,
        device,
        auth.state,
        auth.cloud?.userId,
        targets
      ])
    )
    .digest('hex')
  return { digest, ids }
}

export async function prepareUpdateRecovery(root: string, version: string, device: string) {
  const { digest } = await recoveryTargets(device, version)
  return () =>
    writeDurableSecureJsonFile(join(root, 'update-targets.json'), {
      version,
      digest,
      attempt: randomUUID()
    })
}

async function verifyTerminalEcho(root: string) {
  const token = randomUUID()
  const signal = AbortSignal.timeout(10000)
  const pty = await spawnUnifiedPty(
    '/bin/sh',
    ['-c', 'read -r line && printf "ok-%s\\n" "$line"'],
    {
      cols: 80,
      rows: 4,
      cwd: root,
      env: { TERM: 'xterm-256color', PATH: '/usr/bin:/bin' },
      signal,
      spawnTimeoutMs: 10000
    }
  )
  let output = ''
  const data = pty.onData((chunk) => {
    output = (output + chunk).slice(-1024)
  })
  const exited = Promise.withResolvers<number>()
  const exit = pty.onExit(({ exitCode }) => exited.resolve(exitCode))
  const abort = () => exited.reject(new Error('Terminal self-test timed out'))
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    pty.write(`${token}\r`)
    if ((await exited.promise) !== 0 || !output.includes(`ok-${token}`)) {
      throw new Error('Terminal self-test failed')
    }
  } catch (error) {
    try {
      pty.kill()
    } catch {
      // Best-effort cleanup before rethrowing the self-test failure.
    }
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    data.dispose()
    exit.dispose()
  }
}

export async function verifyUpdateRecovery(root: string, version: string, device: string) {
  const saved = JSON.parse(await readFile(join(root, 'update-targets.json'), 'utf8'))
  const { digest, ids } = await recoveryTargets(device, version)
  if (saved.version !== version || saved.digest !== digest) {
    throw new Error('Update recovery targets changed')
  }
  await verifyInstalledSnapshot(root, version)
  await verifyTerminalEcho(root)
  await Promise.all(ids.map((id) => openRuntimeRelay(device, id)))
  return (
    verifiedMygoDeviceId() === device && (await recoveryTargets(device, version)).digest === digest
  )
}
