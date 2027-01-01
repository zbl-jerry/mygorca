import { randomUUID } from 'node:crypto'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-transport'
import { watches, type Watch } from './forward-registry'
import { FileWatch } from '#shared/rpc-contract/filesystem/files-target-params'
import type { RemoteRuntimeSharedSubscription } from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { REMOTE_RUNTIME_MAX_SUBSCRIPTIONS } from '#shared/remote-runtime/remote-runtime-memory-limits'
import { verifiedMygoDeviceId } from '../mygo-device'
import { openRuntimeRelay, relayConnection } from './desktop-hosts'

// A late unwatch may follow a remote end, or retry a lost acknowledgement.
const ended = new WeakMap<Watch['socket'], Map<string, { runtimeId: string; target: string }>>()

function rememberEnd(id: string, watch: Watch): void {
  if (!watch.runtimeId || watch.socket.readyState !== 1) {
    return
  }
  const recent = ended.get(watch.socket) ?? new Map<string, { runtimeId: string; target: string }>()
  recent.set(id, { runtimeId: watch.runtimeId, target: watch.target })
  if (recent.size > REMOTE_RUNTIME_MAX_SUBSCRIPTIONS) {
    recent.delete(recent.keys().next().value!)
  }
  ended.set(watch.socket, recent)
}

export function unwatchRelayFiles(
  target: string,
  socket: AuthenticatedMobileSocket,
  params: unknown
) {
  if (
    typeof params !== 'object' ||
    params === null ||
    !('subscriptionId' in params) ||
    typeof params.subscriptionId !== 'string'
  ) {
    throw new Error('Unknown Relay file watch')
  }
  const { subscriptionId } = params
  const previous = ended.get(socket.ws)?.get(subscriptionId)
  if (previous?.target === target) {
    return previous.runtimeId
  }
  const watch = watches.get(subscriptionId)
  if (!watch?.runtimeId || watch.socket !== socket.ws || watch.target !== target) {
    throw new Error('Unknown Relay file watch')
  }
  watch.stop()
  return watch.runtimeId
}

type Event = { type: string; subscriptionId?: string }

export async function watchRelayFiles(
  target: string,
  socket: AuthenticatedMobileSocket,
  args: unknown,
  respond: (response: RuntimeRpcResponse<unknown>) => void
): Promise<void> {
  if (watches.size >= REMOTE_RUNTIME_MAX_SUBSCRIPTIONS) {
    throw new Error('Too many Relay file watches')
  }
  const params = FileWatch.parse(args)
  const device = socket.device.deviceId
  const binding = relayConnection(device, target)
  const id = randomUUID()
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let stream: RemoteRuntimeSharedSubscription | undefined
  let attempt = 0
  let failures = 0
  let resync = false
  function closeStream() {
    const activeStream = stream
    stream = undefined
    activeStream?.close()
  }
  function stop() {
    if (!watches.delete(id)) {
      return
    }
    attempt++
    rememberEnd(id, watch)
    clearTimeout(timer)
    socket.ws.off('close', stop)
    controller.abort()
    closeStream()
  }
  const watch: Watch = { socket: socket.ws, target, stop }
  function isStale(token: number): boolean {
    return token !== attempt
  }
  function isValid(): boolean {
    if (
      controller.signal.aborted ||
      socket.ws.readyState !== 1 ||
      verifiedMygoDeviceId() !== device
    ) {
      return false
    }
    try {
      return relayConnection(device, target) === binding
    } catch {
      return false
    }
  }
  function retry(token: number) {
    if (isStale(token)) {
      return
    }
    closeStream()
    if (!isValid() || failures >= 12) {
      if (!controller.signal.aborted) {
        respond({
          ok: false,
          id,
          error: { code: 'remote_runtime_unavailable', message: 'Relay file watch ended' }
        })
      }
      stop()
      return
    }
    if (!timer) {
      resync = true
      timer = setTimeout(
        () => {
          timer = undefined
          const nextToken = ++attempt
          void start(nextToken).catch(() => retry(nextToken))
        },
        Math.min(500 * 2 ** failures++, 5000)
      )
      timer.unref()
    }
  }
  async function start(token: number) {
    closeStream()
    if (isStale(token)) {
      return
    }
    if (!isValid()) {
      throw new Error('Relay file watch ended')
    }
    const link = await openRuntimeRelay(device, target)
    if (isStale(token)) {
      return
    }
    if (!isValid()) {
      throw new Error('Relay file watch ended')
    }
    const nextStream = await link.subscribe<Event>(
      'files.watch',
      params,
      15000,
      {
        onResponse(response) {
          if (isStale(token)) {
            return
          }
          if (!isValid()) {
            stop()
            return
          }
          if (!response.ok) {
            respond(response)
            stop()
            return
          }
          const { result, _meta } = response
          watch.runtimeId = _meta.runtimeId
          respond(
            result.subscriptionId
              ? { ...response, result: { ...result, subscriptionId: id } }
              : response
          )
          if (result.type === 'end') {
            stop()
          } else if (result.type === 'ready') {
            failures = 0
            if (resync) {
              resync = false
              respond({
                ...response,
                result: {
                  type: 'changed',
                  worktree: params.worktree,
                  events: [{ kind: 'overflow', absolutePath: '' }]
                }
              })
            }
          }
        },
        onClose: () => retry(token),
        onError: () => retry(token)
      },
      controller.signal,
      { binaryChannel: true, channelCapabilities: socket.clientCapabilities }
    )
    if (isStale(token)) {
      nextStream.close()
      return
    }
    if (!isValid()) {
      nextStream.close()
      throw new Error('Relay file watch ended')
    }
    stream = nextStream
  }
  watches.set(id, watch)
  socket.ws.once('close', stop)
  try {
    await start(++attempt)
  } catch (error) {
    stop()
    throw error
  }
}
