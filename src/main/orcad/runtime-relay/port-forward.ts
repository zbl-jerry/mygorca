import { randomUUID } from 'node:crypto'
import type { RecordEntry } from './desktop-credentials'
import type { z } from 'zod'
import { PairedPortForwardTunnel } from '../../ports/paired-forwards/paired-port-forward-tunnel'
import { PairedPortForwardProvider } from '../../ports/paired-forwards/paired-port-forward-provider'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { assertSocksClientOwnerLookup } from '../../browser/network/tunnels/remote-browser-socks-client-owner'
import {
  active,
  pending,
  forwardSpec,
  forwardIntent,
  forwardsChanged,
  liveForwards,
  type ForwardIntent
} from './forward-registry'
import {
  openRuntimeRelay,
  relayConnection,
  savedForwards,
  saveForwards,
  isCurrentRelay,
  loadRelayForwards
} from './desktop-hosts'

export function forwardToStop(device: string, id: string) {
  const item = active.get(id)
  if (item?.device === device) {
    return { ...item.entry, environmentId: item.entry.connectionId }
  }
  const failed = pending.get(id)
  return failed?.device === device ? failed.intent : null
}

export async function manageForward(device: string, op: string, arg: string) {
  if (op === 'relay.forwards') {
    loadRelayForwards(device)
    return liveForwards(device)
  }
  if (op === 'relay.stopForward') {
    const spec = forwardToStop(device, arg)
    if (!spec) {
      return false
    }
    const saved = savedForwards(device, spec.environmentId)
    saveForwards(
      device,
      spec.environmentId,
      saved.filter((intent) => intent.id !== arg)
    )
    pending.delete(arg)
    const listener = active.get(arg)
    if (listener) {
      listener.stop()
    } else {
      forwardsChanged()
    }
    return true
  }
  if (op !== 'relay.forward') {
    throw new Error('Unknown port operation')
  }
  const spec = forwardSpec.parse(JSON.parse(arg))
  return startForward(device, spec, relayConnection(device, spec.environmentId))
}

type Connection = ReturnType<typeof relayConnection>
const restoring = new Set<ForwardIntent>()
export function restoreForwards(device: string, host: RecordEntry) {
  const { id: environmentId, connection } = host
  for (const intent of host.forwards ?? []) {
    if (active.has(intent.id) || restoring.has(intent)) {
      continue
    }
    restoring.add(intent)
    void startForward(device, intent, connection, intent)
      .catch(() => {
        try {
          if (
            isCurrentRelay(device, environmentId, connection) &&
            savedForwards(device, environmentId).includes(intent)
          ) {
            pending.set(intent.id, { device, intent })
            forwardsChanged()
          }
        } catch {
          // The directory was retired during startup.
        }
      })
      .finally(() => restoring.delete(intent))
  }
}

async function startForward(
  device: string,
  spec: z.infer<typeof forwardSpec>,
  connection: Connection,
  saved?: ForwardIntent
) {
  const { environmentId, localPort, remotePort, remoteHost, label } = spec
  const fingerprint = runtimeHostKeyFingerprint(connection.hostPublicKeyB64)
  const pairedDeviceId = connection.pairedDeviceId
  const id = saved?.id ?? randomUUID()
  const assertCurrent = () => {
    if (
      !pairedDeviceId ||
      !isCurrentRelay(device, environmentId, connection) ||
      (saved &&
        (saved.fingerprint !== fingerprint ||
          saved.pairedDeviceId !== pairedDeviceId ||
          !savedForwards(device, environmentId).includes(saved)))
    ) {
      throw new Error('Pairing or forward authorization changed')
    }
  }
  assertCurrent()
  await assertSocksClientOwnerLookup('Mygorca port forward')
  assertCurrent()
  let failed = false
  let stopListener: (() => void) | undefined
  const tunnel = new PairedPortForwardTunnel(
    environmentId,
    fingerprint,
    async () => {
      assertCurrent()
      const link = await openRuntimeRelay(
        device,
        environmentId,
        NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY
      )
      assertCurrent()
      return {
        connection,
        connectionWindowRefusal: 'This host needs bounded connection windows',
        subscribe: (method, params, timeoutMs, callbacks, options) =>
          link.subscribe(method, params, timeoutMs, callbacks, options.signal, {
            binaryChannel: true,
            channelCapabilities: options.clientCapabilities
          })
      }
    },
    () => {
      failed = true
      stopListener?.()
    }
  )
  try {
    await tunnel.ensureConnected()
    assertCurrent()
    const forward = await new PairedPortForwardProvider().start(tunnel, {
      id,
      connectionId: environmentId,
      remotePort,
      remoteHost,
      localHost: '127.0.0.1',
      localPort,
      label
    })
    let intent = saved
    try {
      assertCurrent()
      if (failed || (saved && forward.entry.localPort !== localPort)) {
        throw new Error('Forward unavailable')
      }
      if (!saved) {
        intent = forwardIntent.parse({
          ...spec,
          id,
          localPort: forward.entry.localPort,
          fingerprint,
          pairedDeviceId
        })
        saveForwards(device, environmentId, [...savedForwards(device, environmentId), intent])
      }
    } catch (error) {
      forward.dispose()
      throw error
    }
    const stop = (suspend = false) => {
      stopListener = undefined
      active.delete(id)
      if (suspend && intent) {
        pending.set(id, { device, intent })
      }
      forward.dispose()
      tunnel.dispose()
      forwardsChanged()
    }
    stopListener = () => stop(true)
    pending.delete(id)
    active.set(id, { device, entry: forward.entry, stop })
    forwardsChanged()
    return forward.entry
  } catch (error) {
    tunnel.dispose()
    throw error
  }
}
