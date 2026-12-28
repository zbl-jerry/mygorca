import { selfHostedOperationDisabled } from '../../../shared/self-hosted/feature-policy'
import { unwatchRelayFiles, watchRelayFiles } from './file-watch'
import { isEndResult } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import { relayInput } from './session'
import { verifiedRuntimeRelay } from './desktop-hosts'
import { verifiedMygoDeviceId } from '../mygo-device'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-transport'
import type { RpcRequest, RpcMethod, RpcStreamingMethod } from '../../runtime/rpc/core'
import { isStreamingMethod } from '../../runtime/rpc/core'
import type { RpcBinarySender } from '../../runtime/rpc/transports/rpc-binary-sender'
import type { RemoteRuntimeSharedSubscription } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const relayReadMethods = new Set([
  'status.get',
  'repo.list',
  'worktree.detectedList',
  'worktree.list'
])

export async function forwardDesktopRelay(
  target: string,
  socket: AuthenticatedMobileSocket | undefined,
  request: RpcRequest,
  method: RpcMethod | RpcStreamingMethod | null,
  reply: (message: string) => void,
  sendBinary: RpcBinarySender
): Promise<void> {
  if (selfHostedOperationDisabled(request.method, request.params)) {
    reply(
      JSON.stringify({
        id: request.id,
        ok: false,
        error: { code: 'forbidden', message: 'This feature is disabled in Mygorca.' }
      })
    )
    return
  }
  if (
    !socket ||
    !socket.transcriptHashB64 ||
    socket.transport.transport !== 'direct' ||
    socket.transport.sourceClass !== 'loopback' ||
    !socket.transport.hasUpgradeOrigin ||
    verifiedMygoDeviceId() !== socket.device.deviceId ||
    !method ||
    method.name !== request.method ||
    (method.permission !== 'workspace' &&
      (isStreamingMethod(method) || !relayReadMethods.has(request.method))) ||
    /^(pairing|mobileRelay|orcaAccount|desktop|relay|runtimeRelay|network\.portForward|rpc)(\.|$)/.test(
      request.method
    ) ||
    request.binaryChannel !== undefined
  ) {
    throw new Error('Relay operation refused')
  }
  if (method.params && !method.params.safeParse(request.params ?? {}).success) {
    throw new Error('Invalid arguments')
  }
  const device = socket.device.deviceId
  const alive = () => socket.ws.readyState === 1 && verifiedMygoDeviceId() === device
  if (!alive()) {
    throw new Error('Relay device no longer connected')
  }
  const requestId = request.id
  const respond = (response: RuntimeRpcResponse<unknown>) => {
    if (alive()) {
      reply(JSON.stringify({ ...response, id: requestId }))
    }
  }
  const { expectedRuntimeId } = request
  if (
    expectedRuntimeId !== undefined &&
    (typeof expectedRuntimeId !== 'string' ||
      !expectedRuntimeId.trim() ||
      request.method === 'files.watch' ||
      request.method === 'files.unwatch')
  ) {
    throw new Error('Invalid or unsupported Relay runtime pin')
  }
  if (request.method === 'files.unwatch') {
    const runtimeId = unwatchRelayFiles(target, socket, request.params)
    respond({ id: request.id, ok: true, result: { unsubscribed: true }, _meta: { runtimeId } })
    return
  }
  if (request.method === 'files.watch') {
    return watchRelayFiles(target, socket, request.params, respond)
  }
  const { link, status, metaRuntimeId, guard, assertCurrent } = await verifiedRuntimeRelay(
    device,
    target
  )
  const beforeSend = () => {
    assertCurrent()
    guard()
    if (!alive()) {
      throw new Error('Relay device no longer connected')
    }
  }
  beforeSend()
  if (
    expectedRuntimeId !== undefined &&
    (metaRuntimeId !== expectedRuntimeId || status.runtimeId !== expectedRuntimeId)
  ) {
    throw new Error('Relay runtime changed before sending')
  }
  if (!isStreamingMethod(method)) {
    respond(
      await link.request(request.method, request.params, 30000, { expectedRuntimeId }, undefined, {
        beforeSend
      })
    )
    return
  }
  const terminal =
    request.method === 'terminal.multiplex' || request.method === 'terminal.subscribe'
  const controller = new AbortController()
  let stream: RemoteRuntimeSharedSubscription | undefined
  const send = (bytes: Uint8Array) => {
    if (!alive() || !link.isReady() || !stream?.sendBinary(bytes)) {
      interrupt()
    }
  }
  const stop = () => {
    socket.ws.off('close', stop)
    if (relayInput.get(socket.connectionId) === send) {
      relayInput.delete(socket.connectionId)
    }
    if (controller.signal.aborted) {
      return
    }
    controller.abort()
    stream?.close()
  }
  const interrupt = () => {
    if (controller.signal.aborted) {
      return
    }
    // A terminal uses a dedicated Web connection. Closing it wakes its normal recovery path.
    if (terminal && socket.ws.readyState === 1) {
      socket.ws.close(1012, 'Relay terminal interrupted')
    } else {
      respond({
        ok: false,
        id: requestId,
        error: { code: 'remote_runtime_unavailable', message: 'Relay subscription ended' }
      })
    }
    stop()
  }
  if (terminal) {
    if (relayInput.has(socket.connectionId)) {
      throw new Error('Dedicated terminal socket required')
    }
    relayInput.set(socket.connectionId, send)
  }
  socket.ws.once('close', stop)
  try {
    stream = await link.subscribe(
      request.method,
      request.params,
      30000,
      {
        onResponse: (response) => {
          respond(response)
          if (!response.ok || isEndResult(response.result)) {
            stop()
          }
        },
        onBinary: (bytes) => {
          if (!alive() || sendBinary(bytes) === false) {
            interrupt()
          }
        },
        onClose: interrupt,
        onError: interrupt
      },
      controller.signal,
      { binaryChannel: true, channelCapabilities: socket.clientCapabilities, beforeSend }
    )
    if (controller.signal.aborted) {
      stream.close()
    }
  } catch (error) {
    stop()
    throw error
  }
}

export async function dispatchDesktopRelayRequest(
  target: string,
  socket: AuthenticatedMobileSocket | undefined,
  request: RpcRequest,
  method: RpcMethod | RpcStreamingMethod | null,
  reply: (message: string) => void,
  sendBinary: RpcBinarySender,
  buildError: (id: string, code: string, message: string) => unknown
): Promise<void> {
  try {
    await forwardDesktopRelay(target, socket, request, method, reply, sendBinary)
  } catch {
    const message = 'Relay request failed. Check the remote result before retrying.'
    reply(JSON.stringify(buildError(request.id, 'remote_runtime_unavailable', message)))
  }
}
