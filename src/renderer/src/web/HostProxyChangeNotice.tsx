import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { invokeMygo } from './preload-api/mygo'
import { useActiveWorktreeId } from '@/store/workspaces/selection/use-selected-worktree'
import { getActiveWorktreeRuntimeEnvironmentId } from '@/components/terminal/workbench/terminal-workspace-model'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'

export default function HostProxyChangeNotice() {
  const workspace = useActiveWorktreeId()
  const current = useRef(workspace)
  useEffect(() => {
    current.current = workspace
  }, [workspace])
  useEffect(() => {
    let previous: string | undefined
    let revision: symbol | null = null
    let delay = 60_000
    async function check() {
      if (!isWindowVisible()) {
        return
      }
      const request = Symbol()
      revision = request
      try {
        const { revision: routeRevision, active } = await invokeMygo<{
          revision: string
          active: boolean
        }>('settings.proxyStatus', 'watch')
        if (request !== revision || !isWindowVisible() || typeof routeRevision !== 'string') {
          return
        }
        delay = 60_000
        const changed = previous !== undefined && previous !== routeRevision
        previous = routeRevision
        if (!changed) {
          return
        }
        window.dispatchEvent(new Event('mygorca-proxy-changed'))
        if (!active) {
          return
        }
        toast(
          translate(
            'web.mygo.proxy.changedToast',
            'Local proxy settings changed. Existing sessions keep their previous environment.'
          ),
          {
            id: 'local-proxy-changed',
            action: {
              label: translate('web.mygo.proxy.newTerminal', 'New terminal'),
              onClick: async () => {
                const worktreeId = current.current
                const local = await window.api.runtimeEnvironments.resolve({ selector: 'active' })
                if (!worktreeId || getActiveWorktreeRuntimeEnvironmentId(worktreeId) !== local.id) {
                  toast(
                    translate(
                      'web.mygo.proxy.selectLocalWorkspace',
                      'Select a workspace on this Mac to open a new terminal.'
                    )
                  )
                  return
                }
                await createWebRuntimeSessionTerminalOnHost(
                  { worktreeId, environmentId: local.id, activate: true },
                  { userAct: true }
                )
              }
            }
          }
        )
      } catch {
        if (request === revision) {
          delay = Math.min(delay * 2, 5 * 60_000)
        }
      }
    }
    const stop = installWindowVisibilityTimeoutPoller({
      run: check,
      getDelayMs: () => delay,
      replayVisibilityWhileInFlight: () => true
    })
    const events = ['online', 'mygorca-resumed', 'mygorca-proxy-saved']
    for (const event of events) {
      window.addEventListener(event, check)
    }
    return () => {
      revision = null
      stop()
      for (const event of events) {
        window.removeEventListener(event, check)
      }
    }
  }, [])
  return null
}
