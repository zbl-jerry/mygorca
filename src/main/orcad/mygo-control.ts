import { nativeClaudeMenu, applyDesktopClaudeChange, listDesktopClaude } from './mygo-claude'
import { readMygoActivity, shouldKeepAwake, type MygoWork } from './mygo-work'
import { createMygoApproval, parseRuntimePairingShareOptions } from './mygo-approval'
import { hostProxySnapshot } from '../network/host-proxy-status'
import { manageMygoProxy } from './mygo-proxy'
import { verifyUpdateRecovery } from './mygo-update-recovery'
import { stopForMygoUpdate } from './mygo-update'
import { setRelayReconciler } from './runtime-relay/session'
import { manageForward } from './runtime-relay/port-forward'
import { isSelfHostedEndpoint } from '#shared/network/cloud-service-url'
import type { Socket } from 'node:net'
import { installMygoRecovery, readMygoHandshake } from './mygo-recovery'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getLocalPtyProvider } from '../providers/pty/registry'
import type { ServeReadiness } from '../server/serve-readiness'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { getOrcaProfileListState } from '../orca-profiles/profile-index-store'
import {
  listPairingNetworkInterfaces,
  listRuntimeAccessGrants,
  requestRuntimePairingUrl,
  revokeRuntimeAccessGrant
} from '../runtime/rpc/server/pairing/runtime-access-sharing'
import {
  getOrcaCloudAuthConfig,
  hasCloudServerEnvironmentOverride
} from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import {
  requireCustomCloudServer,
  switchCloudServer,
  testCloudServerConnection
} from '../orca-profiles/cloud-auth/profile-cloud-server-settings'
import { resolveOrcaServerSignIn } from '../orca-profiles/orca-server-sign-in-slot'
import {
  isOrcaAccountApprovalPrompt,
  isOnOrcaCloudOrigin
} from '#shared/orca-account-server-sign-in'
import { mygoAccount } from './orcad-orca-account'
import { orcadServedProfileId } from '../claude/orcad-served-profile'
import {
  bindMygoProfile,
  mygoPairingFailed,
  revokeMygoBinding,
  verifiedMygoDeviceId
} from './mygo-device'
import type { OrcadRelay } from './orcad-relay'
import {
  closeRuntimeRelays,
  installDesktopRelayCleanup,
  importRuntimeRelay,
  listRuntimeRelays,
  suspendRuntimeRelay,
  resumeRuntimeRelay,
  forgetRuntimeRelay
} from './runtime-relay/desktop-hosts'

export async function openMygoControl(
  ready: ServeReadiness,
  store: Store,
  rpc: OrcaRuntimeRpcServer,
  relay: OrcadRelay,
  restartPush: () => void,
  work: MygoWork
): Promise<() => void> {
  const profile = orcadServedProfileId()
  const root = process.env.ORCA_USER_DATA
  if (!profile || !root) {
    throw new Error('Mygorca profile unavailable')
  }
  const handshake = await readMygoHandshake()
  bindMygoProfile(root, profile, rpc, ready.pairing.available ? ready.pairing.deviceId : undefined)
  const cleanup = installDesktopRelayCleanup(profile, rpc)
  setRelayReconciler(cleanup.reconcile)
  const stop = await installMygoRecovery(root, handshake, profile, ready, createDispatcher)
  return () => {
    setRelayReconciler()
    cleanup.dispose()
    closeRuntimeRelays()
    stop()
  }
  function createDispatcher(connection: Socket, generation: string) {
    const lifetime = new AbortController()
    connection.once('close', () => lifetime.abort())
    connection.once('end', () => lifetime.abort())
    const approval = createMygoApproval(store)
    let flowId = ''
    const owner = `mygo:${generation}`
    return async (op: string, arg: string, replyFlushed: Promise<void>): Promise<unknown> => {
      if (op === 'host.pairingFailed') {
        return mygoPairingFailed()
      }
      if (op === 'host.ping') {
        return ready.runtimeId
      }
      if (op === 'host.stop' && !arg) {
        setImmediate(() => process.kill(process.pid, 'SIGTERM'))
        return null
      }
      if (op === 'host.activity' || op === 'host.repair') {
        const activity = await readMygoActivity(work, rpc)
        if (op === 'host.repair') {
          if (
            lifetime.signal.aborted ||
            connection.destroyed ||
            !profile ||
            activity.terminals ||
            activity.chats ||
            activity.agents ||
            activity.requestsInFlight ||
            activity.automations ||
            orcadServedProfileId() !== profile
          ) {
            throw new Error('Cannot replace an active desktop pairing')
          }
          closeRuntimeRelays(true)
          revokeMygoBinding(profile, rpc)
        }
        return activity
      }
      const device = verifiedMygoDeviceId()
      if (!device || orcadServedProfileId() !== profile) {
        throw new Error('No verified desktop device')
      }
      if (op === 'host.verifyUpdate' && root) {
        return verifyUpdateRecovery(root, arg, device)
      }
      if (op === 'host.stopForUpdate') {
        return stopForMygoUpdate(
          arg,
          root,
          rpc,
          work,
          device,
          () =>
            !lifetime.signal.aborted &&
            !connection.destroyed &&
            !connection.readableEnded &&
            verifiedMygoDeviceId() === device &&
            orcadServedProfileId() === profile,
          replyFlushed
        )
      }
      if (op === 'host.shouldKeepAwake') {
        return shouldKeepAwake(work, arg)
      }
      if (op === 'host.verifyDevice') {
        return true
      }
      const checkController = () => {
        if (
          lifetime.signal.aborted ||
          connection.destroyed ||
          connection.readableEnded ||
          verifiedMygoDeviceId() !== device ||
          orcadServedProfileId() !== profile
        ) {
          throw new Error('Desktop controller disconnected')
        }
      }
      if (op === 'claude.list') {
        return listDesktopClaude(arg)
      }
      if (op === 'claude.choices' || op === 'claude.default') {
        return nativeClaudeMenu(op, arg, checkController)
      }
      const account = mygoAccount()
      const pairingOp = op.startsWith('pairing.')
      const server = pairingOp ? null : await resolveOrcaServerSignIn()
      if (!pairingOp && !server) {
        throw new Error('Sign in unavailable')
      }
      const requireServer = () => {
        if (!server) {
          throw new Error('Sign in unavailable')
        }
        return server
      }
      checkController()
      if (op === 'host.preview') {
        return approval.preview(device, arg)
      }
      if (op === 'host.accept') {
        const change = approval.consume(device, arg)
        if (change.op === 'claude.edit') {
          return applyDesktopClaudeChange(change.arg, () => {
            change.revalidate()
            checkController()
          })
        }
        op = change.op
        arg = change.arg
      } else if (approval.required(op)) {
        throw new Error('Native confirmation required')
      }
      switch (op) {
        case 'pairing.interfaces':
          return listPairingNetworkInterfaces(rpc)
        case 'pairing.grants':
          return listRuntimeAccessGrants(rpc)
        case 'pairing.runtimeUrl':
          return requestRuntimePairingUrl(rpc, parseRuntimePairingShareOptions(arg))
        case 'pairing.revokeAccess':
          return revokeRuntimeAccessGrant(rpc, arg)
        case 'relay.forward':
        case 'relay.stopForward':
        case 'relay.forwards':
          return manageForward(device, op, arg)
        case 'relay.suspend':
          return suspendRuntimeRelay(device, arg)
        case 'relay.resume':
          return resumeRuntimeRelay(device, arg)
        case 'relay.list': {
          const { state } = account.getAuthStatus()
          return state === 'unconfigured' || state === 'local' ? [] : listRuntimeRelays(device)
        }
        case 'relay.import':
          return importRuntimeRelay(device, arg)
        case 'relay.forget':
          return forgetRuntimeRelay(device, arg)
        case 'settings.proxyStatus': {
          if (arg !== 'watch') {
            return manageMygoProxy(store, op, arg)
          }
          const snapshot = await hostProxySnapshot(store.getSettings())
          const active = Boolean(
            getStructuredAgentSessionHost()?.chatSessionCount() ||
            work.agentStates().some((agent) => agent.state === 'working') ||
            (await getLocalPtyProvider().listProcesses()).length
          )
          return { ...snapshot, active }
        }
        case 'settings.proxy':
        case 'settings.proxyTest':
        case 'settings.proxyManual':
          return manageMygoProxy(store, op, arg)
        case 'cloud.settings':
          return {
            settings: store.getSettings().customCloudServer ?? {
              enabled: false,
              authServerUrl: '',
              relayDirectorUrl: '',
              clientId: 'orca-desktop'
            },
            allowLoopbackHttp: false,
            environmentOverrides: hasCloudServerEnvironmentOverride(),
            managedPinned: false
          }
        case 'cloud.test':
        case 'cloud.switch': {
          const settings = requireCustomCloudServer(JSON.parse(arg), true)
          if (op === 'cloud.test') {
            return testCloudServerConnection(settings, true)
          }
          return switchCloudServer(settings, {
            store,
            account,
            runtimeRpc: rpc,
            packaged: true,
            stopRelay: () => {
              rpc.getRelayRevokeOutbox().assertIntact()
              // Only the sign-out hook retires saved hosts, after pairing cleanup succeeds.
              closeRuntimeRelays()
              relay.stopForServerSwitch()
            },
            restartRelay: () => relay.restartAfterServerSwitch(rpc),
            restartPush
          })
        }
        case 'account.list':
          return { ...getOrcaProfileListState(), multiProfileUi: false }
        case 'account.status':
          return account.getAuthStatus()
        case 'account.refresh':
          return account.refreshAuth()
        case 'account.out':
          closeRuntimeRelays(true)
          await requireServer().signOut()
          return {
            status: 'signed-out',
            auth: account.getAuthStatus(),
            ...getOrcaProfileListState()
          }
        case 'account.cancel':
          if (flowId) {
            await requireServer().cancelSignIn(owner, flowId)
          }
          return null
        case 'account.start':
        case 'account.wait': {
          const config = getOrcaCloudAuthConfig()
          if (!config.configured || !isSelfHostedEndpoint(config.config.apiBaseUrl)) {
            throw new Error('HTTPS required')
          }
          const state =
            op === 'account.start'
              ? requireServer().startSignIn(owner, 'sign-in', { approveInBrowser: true })
              : await requireServer().waitSignIn(
                  owner,
                  flowId,
                  Number(arg),
                  AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)])
                )
          flowId = state.flowId
          const prompt = state.prompt
          if (
            prompt &&
            (!isOrcaAccountApprovalPrompt(prompt) ||
              !isOnOrcaCloudOrigin(prompt.verificationUrl, config.config.apiBaseUrl))
          ) {
            throw new Error('Untrusted approval page')
          }
          return { flowId, phase: state.phase, revision: state.revision, prompt }
        }
        default:
          throw new Error('Unknown operation')
      }
    }
  }
}
