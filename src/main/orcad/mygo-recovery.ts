import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { connect, createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { access, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ServeReadiness } from '../server/serve-readiness'
import { errorMessage } from '#shared/errors/error-message'
import { collectTerminalDaemonHealth } from './diagnostics/orcad-health'
import { readOrcadProcessStartedAtMs } from './instance-lock/orcad-process-start-time'
import { boundMygoDeviceId } from './mygo-device'
import { orcadServedProfileId } from '../claude/orcad-served-profile'

export async function readMygoHandshake() {
  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 4096) {
      throw new Error('Invalid control input')
    }
  }
  const { socket, secret, generation, recoveryKey } = JSON.parse(input)
  if (
    typeof socket !== 'string' ||
    typeof recoveryKey !== 'string' ||
    recoveryKey.length < 24 ||
    !/^[A-Za-z0-9]+$/.test(generation) ||
    typeof secret !== 'string' ||
    typeof generation !== 'string' ||
    secret.length < 24 ||
    generation.length < 24
  ) {
    throw new Error('Invalid Mygorca handshake')
  }
  return { socket, secret, generation, recoveryKey }
}

type Dispatch = (op: string, arg: string, replyFlushed: Promise<void>) => Promise<unknown>

export async function installMygoRecovery(
  root: string,
  handshake: Awaited<ReturnType<typeof readMygoHandshake>>,
  profile: string,
  ready: ServeReadiness,
  createDispatcher: (socket: Socket, generation: string) => Dispatch
): Promise<() => void> {
  const { socket, secret, generation, recoveryKey: key } = handshake
  const first = connect(socket)
  await once(first, 'connect')
  first.on('error', () => first.destroy())
  const identity = {
    version: 1,
    profile,
    startedAtMs: Math.floor(readOrcadProcessStartedAtMs(process.pid) ?? performance.timeOrigin),
    runtimeId: ready.runtimeId,
    boundEndpoint: ready.boundEndpoint,
    build: ready.health?.buildVersion,
    buildHash: ready.health?.buildHash
  }
  const hello = { ...identity, secret, generation, deviceId: boundMygoDeviceId() }
  first.write(`${JSON.stringify(hello)}\n`)
  let active: Socket | null = first
  let stopping = false
  let committed = false
  // The shell must save its recovery key before the host can outlive it.
  const commitTimeout = setTimeout(() => first.destroy(), 90000)
  first.once('close', () => {
    clearTimeout(commitTimeout)
    if (!committed && !stopping) {
      process.kill(process.pid, 'SIGTERM')
    }
  })
  const run = (socket: Socket, session: string, healthy: boolean): void => {
    active = socket
    const dispatch = createDispatcher(socket, session)
    void serveMygoRequests(socket, session, async (op, arg, replyFlushed) => {
      if (stopping || socket.readableEnded || active !== socket) {
        throw new Error('Controller disconnected')
      }
      if (!committed && socket === first && op === 'host.commit' && !arg) {
        committed = true
        clearTimeout(commitTimeout)
        return true
      }
      if (
        (!committed || !healthy) &&
        op !== 'host.ping' &&
        op !== 'host.stop' &&
        op !== 'host.activity'
      ) {
        throw new Error('Restricted desktop controller')
      }
      if (op === 'host.stopForUpdate' && socket !== first) {
        throw new Error('A recovered host cannot confirm its exit status')
      }
      return dispatch(op, arg, replyFlushed)
    })
      .catch(() => {})
      .finally(() => {
        socket.destroy()
        if (active === socket) {
          active = null
        }
      })
  }
  const path = join(root, `r-${generation.slice(0, 12)}`)
  const mac = (text: string) => createHmac('sha256', key).update(text).digest('hex')
  async function reconnect(socket: Socket): Promise<void> {
    if (active) {
      socket.end('BUSY\n')
      return
    }
    await access(join(root, 'desktop-device.json'))
    if (!committed || stopping || active || socket.destroyed) {
      socket.destroy()
      return
    }
    socket.setTimeout(5000, () => socket.destroy())
    const challenge = randomBytes(32).toString('hex')
    socket.write(`${challenge}\n`)
    const input = createInterface({ input: socket })
    const line = (await once(input, 'line', { signal: AbortSignal.timeout(5000) }))[0]
    input.close()
    const { nonce, proof } = JSON.parse(line)
    if (
      typeof nonce !== 'string' ||
      !/^[a-f0-9]{64}$/.test(nonce) ||
      typeof proof !== 'string' ||
      !/^[a-f0-9]{64}$/.test(proof)
    ) {
      throw new Error('Invalid proof')
    }
    const session = `${generation}:${challenge}:${nonce}`
    if (
      stopping ||
      active ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(mac(`shell:${session}`)))
    ) {
      socket.destroy()
      return
    }
    socket.setTimeout(0)
    active = socket
    try {
      const health = await collectTerminalDaemonHealth().catch(() => null)
      const healthy = health?.selfTest.ok === true
      if (orcadServedProfileId() !== profile || stopping || socket.destroyed || active !== socket) {
        throw new Error('Recovery interrupted')
      }
      const signed = JSON.stringify({ ...identity, healthy, deviceId: boundMygoDeviceId() })
      socket.write(
        `${JSON.stringify({ identity: signed, proof: mac(`host:${session}:${signed}`) })}\n`
      )
      run(socket, session, healthy)
    } catch (error) {
      if (active === socket) {
        active = null
      }
      throw error
    }
  }
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    void reconnect(socket).catch(() => socket.destroy())
  })
  server.listen(path)
  await once(server, 'listening')
  try {
    await chmod(path, 0o600)
  } catch (error) {
    server.close()
    first.destroy()
    throw error
  }
  run(first, generation, true)
  return () => {
    stopping = true
    clearTimeout(commitTimeout)
    server.close()
    active?.destroy()
  }
}

const CONTROL_FRAME_BYTES = 64 * 1024

async function serveMygoRequests(
  connection: Socket,
  generation: string,
  dispatch: Dispatch
): Promise<void> {
  let last = 0
  let pending: Promise<void> | undefined
  async function respond(id: number, op: string, arg: string): Promise<void> {
    const flush = op === 'host.stopForUpdate' ? Promise.withResolvers<void>() : undefined
    try {
      const value = await dispatch(op, arg, flush?.promise ?? Promise.resolve())
      if (!connection.destroyed) {
        const frame = `${JSON.stringify({ id, ok: true, value: value ?? null })}\n`
        connection.write(
          Buffer.byteLength(frame) <= CONTROL_FRAME_BYTES
            ? frame
            : `${JSON.stringify({ id, ok: false })}\n`,
          flush ? () => flush.resolve() : undefined
        )
      } else {
        flush?.resolve()
      }
    } catch (error) {
      flush?.resolve()
      const message = errorMessage(error)
      console.error(`[mygorca-control] ${op} failed:`, message)
      if (!connection.destroyed) {
        connection.write(`${JSON.stringify({ id, ok: false, error: message.slice(0, 512) })}\n`)
      }
    }
  }
  const lines = createInterface({ input: connection })
  try {
    for await (const line of lines) {
      if (Buffer.byteLength(line) >= CONTROL_FRAME_BYTES) {
        break
      }
      const { version, id, generation: instance, op, arg } = JSON.parse(line)
      if (
        connection.destroyed ||
        version !== 1 ||
        instance !== generation ||
        id !== last + 1 ||
        typeof op !== 'string' ||
        typeof arg !== 'string'
      ) {
        break
      }
      last = id
      // The verified controller may stop its host even during a long login poll.
      if (op === 'host.stop' && !arg) {
        await respond(id, op, arg)
        break
      }
      if (pending) {
        break
      }
      pending = respond(id, op, arg).finally(() => {
        pending = undefined
      })
    }
  } finally {
    connection.destroy()
    await pending
  }
}
