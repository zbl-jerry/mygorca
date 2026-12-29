import type { openMygoControl as OpenMygoControl } from '../mygo-control'
import {
  ServeReadinessPublisher,
  type ServeReadiness,
  serveNotices
} from '../../server/serve-readiness'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { buildServePairingReadiness, servePublishMode } from '../../server/serve-pairing-readiness'
import type { OrcadHealth } from '../diagnostics/orcad-health'
import type { OrcadOptions } from './orcad-start-contract'

export async function buildOrcadServeReadiness(input: {
  options: OrcadOptions
  host: { getRuntimeId: () => string; getStatus: () => RuntimeStatus }
  rpc: Pick<OrcaRuntimeRpcServer, 'getWebSocketEndpoint' | 'createPairingOffer'>
  collectHealth: () => Promise<OrcadHealth>
}): Promise<ServeReadiness> {
  return {
    runtimeId: input.host.getRuntimeId(),
    ...(await buildServePairingReadiness(input.options, input.rpc)),
    // WSL CLI reconciliation runs only in desktop launch, so no repair is pending here.
    managedWslCliReconciliation: 'settled',
    // Deployers inspect readiness health to reject hosts whose terminal daemon is unavailable.
    health: await input.collectHealth(),
    notices: serveNotices(input.host.getStatus())
  }
}

export async function publishOrcad(
  options: OrcadOptions,
  ports: Readonly<Parameters<typeof OpenMygoControl>>,
  registerCleanup: (fn: () => void) => void
): Promise<void> {
  if (
    process.env.MYGORCA_CONTROL === '1' &&
    process.env.ORCA_SELF_HOSTED === '1' &&
    options.bind === '127.0.0.1' &&
    options.json &&
    options.webClientRoot
  ) {
    const { openMygoControl } = await import('../mygo-control')
    registerCleanup(await openMygoControl(...ports))
  }
  await new ServeReadinessPublisher().publish(ports[0], servePublishMode(options))
}
