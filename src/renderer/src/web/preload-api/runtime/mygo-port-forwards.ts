import type { RuntimePortForwardsPreloadApi } from '../../../../../preload/api/runtime/runtime-port-forwards-api'
import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import { isRecord } from '#shared/validation/record'
import { invokeMygo } from '@/web/mygo'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getClientForEnvironment,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'

type Snapshot = {
  forwards: PortForwardEntry[]
  pending: { id: string; environmentId: string; remotePort: number; localPort: number }[]
}

function isSnapshot(value: unknown): value is Snapshot {
  return isRecord(value) && Array.isArray(value.forwards) && Array.isArray(value.pending)
}

export function mygoForwards(): RuntimePortForwardsPreloadApi {
  const listeners = new Set<Parameters<RuntimePortForwardsPreloadApi['onChanged']>[0]>()
  let current: PortForwardEntry[] | undefined
  let controller: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const notices = new Set<string>()
  const remove = ({ id }: { id: string }) => invokeMygo<boolean>('relay.stopForward', id)
  function apply({ forwards, pending }: Snapshot) {
    const environments = new Set(
      [...(current ?? []), ...forwards].map((entry) => entry.connectionId)
    )
    current = forwards
    for (const environmentId of environments) {
      const entries = forwards.filter((entry) => entry.connectionId === environmentId)
      for (const listener of listeners) {
        listener({ environmentId, forwards: entries })
      }
    }
    for (const id of notices) {
      if (!pending.some((item) => item.id === id)) {
        notices.delete(id)
        toast.dismiss(id)
      }
    }
    for (const { id, localPort, remotePort } of pending) {
      if (notices.has(id)) {
        continue
      }
      notices.add(id)
      toast.warning(
        translate(
          'mygo.forwards.inactive',
          'Local port {{localPort}} → remote port {{remotePort}} is inactive. Check the pairing and port availability.',
          { localPort, remotePort }
        ),
        {
          id,
          duration: Infinity,
          action: {
            label: translate('mygo.forwards.forget', 'Forget forward'),
            onClick: () => {
              void remove({ id }).catch(() =>
                toast.error(
                  translate('mygo.forwards.failed', 'Could not remove the saved forward.')
                )
              )
            }
          }
        }
      )
    }
  }
  async function subscribe() {
    const attempt = new AbortController()
    controller = attempt
    const reconnect = () => {
      if (attempt.signal.aborted) {
        return
      }
      attempt.abort()
      apply({ forwards: [], pending: [] })
      if (listeners.size) {
        retry = setTimeout(subscribe, 2000)
      }
    }
    try {
      const client = getClientForEnvironment(requireActiveEnvironment())
      await client.subscribe(
        'mygo.forwards.subscribe',
        {},
        {
          onResponse: (response) => {
            if (attempt.signal.aborted) {
              return
            }
            if (!response.ok) {
              return reconnect()
            }
            if (!isSnapshot(response.result)) {
              return reconnect()
            }
            apply(response.result)
          },
          onClose: reconnect,
          onError: reconnect
        },
        { signal: attempt.signal }
      )
    } catch {
      reconnect()
    }
  }
  const list = async () => {
    const before = current
    const entries = await invokeMygo<PortForwardEntry[]>('relay.forwards')
    if (before !== current && current) {
      return current
    }
    if (listeners.size && !current) {
      current = entries
    }
    return entries
  }
  const add: RuntimePortForwardsPreloadApi['add'] = (spec) =>
    invokeMygo<PortForwardEntry>('relay.forward', JSON.stringify(spec))
  return {
    list,
    add,
    update: async () => {
      throw new Error('Stop the forward before changing its ports.')
    },
    remove,
    ensure: async ({ environmentId, remotePort, label, session }) => {
      if (session) {
        throw new Error('Session forwards are unavailable')
      }
      const existing = (await list()).find(
        (e) => e.connectionId === environmentId && e.remotePort === remotePort
      )
      if (existing) {
        return { entry: existing, created: false }
      }
      return {
        entry: await add({
          environmentId,
          remotePort,
          label,
          remoteHost: '127.0.0.1',
          localPort: 0
        }),
        created: true
      }
    },
    endSession: async () => {},
    // Only the approved port may be restored; conflicts are reported as inactive, never moved.
    takeRestoredMoves: async () => [],
    onChanged: (listener) => {
      listeners.add(listener)
      if (listeners.size === 1) {
        void subscribe()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          controller?.abort()
          clearTimeout(retry)
          apply({ forwards: [], pending: [] })
          current = undefined
        }
      }
    }
  }
}
