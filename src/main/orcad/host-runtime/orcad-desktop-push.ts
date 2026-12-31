import process from 'node:process'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getOrcaPushGatewayUrl } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

/** Phones register push tokens with this host; the service stops when orcad quits. */
export function startOrcadDesktopPushService(
  runtime: OrcaRuntimeService,
  runtimeRpc: OrcaRuntimeRpcServer,
  coverage?: Parameters<typeof DesktopPushService.create>[0]['coverage']
): () => void {
  const create = () =>
    DesktopPushService.create({
      runtime,
      runtimeRpc,
      gatewayUrl: getOrcaPushGatewayUrl(process.env, getAppEnvironment().isPackaged()),
      coverage
    })
  let pushService = create()
  pushService?.start()
  getAppEnvironment().onWillQuit(() => pushService?.stop())
  return () => {
    pushService?.stop()
    pushService = create()
    pushService?.start()
  }
}
