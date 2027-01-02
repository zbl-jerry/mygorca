import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { desktopRuntimeRpcOptions } from '../../runtime/rpc/server/desktop-runtime-rpc-options'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcadOptions } from '../serve-startup/orcad-start-contract'
import { orcadCandidateUncommitted } from '../host-lifecycle/orcad-supervisor-channel'
import { resolveOrcadWebClientRoot } from '../serve-startup/orcad-command-arguments'
import { isMygoDesktopControlHost } from '../serve-startup/orcad-mygo-control-gate'
import {
  clearDesktopRuntimeFallbackPort,
  orcadWsPortOptions
} from '../serve-startup/orcad-ws-port-policy'

export function createOrcadRuntimeRpcServer(
  runtime: OrcaRuntimeService,
  userDataPath: string,
  options: OrcadOptions,
  bindHost: string | null,
  onRemoteRuntimeClientReady?: () => void
): OrcaRuntimeRpcServer {
  if (bindHost === null) {
    const app = getAppEnvironment()
    return new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      ...desktopRuntimeRpcOptions(app.isPackaged(), app.getAppPath(), process.env)
    })
  }
  clearDesktopRuntimeFallbackPort(userDataPath)
  // CLI binds stay pinned; MyGo desktop verifies a loopback endpoint at startup and widens only for a confirmed share.
  const bindHostOptions = isMygoDesktopControlHost(options)
    ? { alwaysStartOnLoopback: true }
    : { pinnedBindHost: bindHost }
  return new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    fenceUntilCommitted: orcadCandidateUncommitted(),
    ...bindHostOptions,
    onRemoteRuntimeClientReady: onRemoteRuntimeClientReady && {
      notify: onRemoteRuntimeClientReady,
      includeForwardedPairings: Boolean(options.pairingAddress)
    },
    serveNetworkSources: {
      allowPublic: options.allowPublic === true,
      refusePublic: options.refusePublic === true,
      pairingAddress: options.pairingAddress ?? null
    },
    webClientRoot: resolveOrcadWebClientRoot(options.webClientRoot),
    ...orcadWsPortOptions(options.port)
  })
}
