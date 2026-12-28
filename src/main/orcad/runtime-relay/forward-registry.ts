import type { RpcRequest } from '../../runtime/rpc/core'
import { errorResponse, successResponse } from '../../runtime/rpc/responses/rpc-response'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isVerifiedMygoSocket } from '../mygo-device'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-transport'
import type { PortForwardEntry } from '../../../shared/remote-runtime/ssh/ssh-types'

const createForwardSpecSchema = () =>
  z.strictObject({
    environmentId: z.string().startsWith('mygorca-').max(128),
    remotePort: z.number().int().min(1).max(65535),
    localPort: z.number().int().min(0).max(65535).default(0),
    remoteHost: z.enum(['localhost', '127.0.0.1', '::1']).default('127.0.0.1'),
    label: z.string().max(128).optional()
  })

export const forwardSpec = lazyZodSchema(createForwardSpecSchema)

export const forwardIntent = lazyZodSchema(() =>
  createForwardSpecSchema().extend({
    id: z.uuid(),
    localPort: z.number().int().min(1).max(65535),
    fingerprint: z.string().length(32),
    pairedDeviceId: z.uuid()
  })
)
export type ForwardIntent = z.infer<typeof forwardIntent>

type Listener = { device: string; entry: PortForwardEntry; stop: (suspend?: boolean) => void }
export const active = new Map<string, Listener>()
export const pending = new Map<string, { device: string; intent: ForwardIntent }>()
const observers = new Map<AuthenticatedMobileSocket, () => void>()

export function liveForwards(device: string) {
  return [...active.values()].filter((item) => item.device === device).map((item) => item.entry)
}

export function subscribeForwards(
  socket: AuthenticatedMobileSocket | undefined,
  request: RpcRequest,
  reply: (message: string) => void,
  runtimeId: string
): void {
  if (
    !socket ||
    request.executionHost !== undefined ||
    request.binaryChannel !== undefined ||
    !isVerifiedMygoSocket(socket) ||
    observers.has(socket)
  ) {
    reply(
      JSON.stringify(
        errorResponse(request.id, { runtimeId }, 'forbidden', 'Local desktop pairing required')
      )
    )
    return
  }
  const send = (result: unknown) =>
    reply(JSON.stringify(successResponse(request.id, { runtimeId }, result)))
  const device = socket.device.deviceId
  const publish = () => {
    if (!isVerifiedMygoSocket(socket)) {
      return
    }
    send({
      forwards: liveForwards(device),
      pending: [...pending.values()]
        .filter((item) => item.device === device)
        .map(({ intent: { id, environmentId, localPort, remotePort } }) => ({
          id,
          environmentId,
          localPort,
          remotePort
        }))
    })
  }
  observers.set(socket, publish)
  socket.ws.once('close', () => observers.delete(socket))
  publish()
}

export function forwardsChanged(): void {
  for (const publish of observers.values()) {
    try {
      publish()
    } catch {
      /* A failed observer cannot block listener teardown. */
    }
  }
}

export function closeRelayForwards(environmentId: string, forget = false): void {
  for (const item of active.values()) {
    if (item.entry.connectionId === environmentId) {
      item.stop(!forget)
    }
  }
  if (forget) {
    for (const [id, item] of pending) {
      if (item.intent.environmentId === environmentId) {
        pending.delete(id)
      }
    }
    forwardsChanged()
  }
}

export type Watch = {
  socket: AuthenticatedMobileSocket['ws']
  target: string
  runtimeId?: string
  stop: () => void
}

// The Web client keeps one local handle through changes of the remote subscription ID.
export const watches = new Map<string, Watch>()

export function stopRelayWatches(target: string): void {
  for (const watch of watches.values()) {
    if (watch.target === target) {
      watch.stop()
    }
  }
}
