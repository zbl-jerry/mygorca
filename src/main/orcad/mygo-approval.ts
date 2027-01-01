import { boundedDesktopResponse, previewDesktopClaude } from './mygo-claude'
import { randomUUID } from 'node:crypto'
import { isSelfHostedEndpoint } from '#shared/network/cloud-service-url'
import { runtimeHostKeyFingerprint } from '../runtime/environments/catalog/runtime-environment-host-key'
import {
  getOrcaCloudAuthConfig,
  hasCloudServerEnvironmentOverride
} from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { requireCustomCloudServer } from '../orca-profiles/cloud-auth/profile-cloud-server-settings'
import type { Store } from '../persistence/loading-store/store'
import { previewManualProxy, previewMygoProxy, previewProxyTarget } from './mygo-proxy'
import {
  inspectRelayInvite,
  inspectStoredRelay,
  relayConnection
} from './runtime-relay/desktop-hosts'
import { forwardSpec } from './runtime-relay/forward-registry'
import { forwardToStop } from './runtime-relay/port-forward'
import type { RuntimePairingReach } from '#shared/remote-runtime/pairing/runtime-pairing-reach'

const changes = new Set([
  'claude.edit',
  'cloud.test',
  'cloud.switch',
  'account.start',
  'account.out',
  'relay.import',
  'relay.forward',
  'relay.stopForward',
  'relay.forget',
  'settings.proxy',
  'settings.proxyManual',
  'settings.proxyTest',
  'pairing.runtimeUrl',
  'pairing.revokeAccess'
])

function isRuntimePairingReach(value: unknown): value is RuntimePairingReach {
  return value === 'this-computer' || value === 'network' || value === 'relay'
}

/** Parses the renderer's share options; unknown keys and malformed values are refused before preview. */
export function parseRuntimePairingShareOptions(arg: string): {
  address?: string
  rotate?: boolean
  reach?: RuntimePairingReach
} {
  let value: unknown
  try {
    value = arg ? JSON.parse(arg) : {}
  } catch {
    throw new Error('Invalid pairing request')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid pairing request')
  }
  const has = (key: string) => key in value
  if (Object.keys(value).some((key) => !['address', 'rotate', 'reach'].includes(key))) {
    throw new Error('Invalid pairing request')
  }
  const address = has('address') && 'address' in value ? value.address : undefined
  if (address !== undefined && (typeof address !== 'string' || address.length > 512)) {
    throw new Error('Invalid pairing address')
  }
  const rotate = has('rotate') && 'rotate' in value ? value.rotate : undefined
  if (rotate !== undefined && typeof rotate !== 'boolean') {
    throw new Error('Invalid pairing request')
  }
  const reach = has('reach') && 'reach' in value ? value.reach : undefined
  if (reach !== undefined && !isRuntimePairingReach(reach)) {
    throw new Error('Invalid pairing reach')
  }
  return {
    ...(typeof address === 'string' && address.trim() ? { address: address.trim() } : {}),
    ...(rotate === true ? { rotate: true } : {}),
    ...(isRuntimePairingReach(reach) ? { reach } : {})
  }
}

function describeChange(store: Store, device: string, op: string, arg: string) {
  switch (op) {
    case 'claude.edit':
      return previewDesktopClaude(arg)
    case 'cloud.test':
    case 'cloud.switch': {
      const settings = requireCustomCloudServer(JSON.parse(arg), true)
      const { authServerUrl, relayDirectorUrl, pushGatewayUrl, clientId } = settings
      if (
        !settings.enabled ||
        hasCloudServerEnvironmentOverride() ||
        !isSelfHostedEndpoint(authServerUrl) ||
        !isSelfHostedEndpoint(relayDirectorUrl) ||
        (pushGatewayUrl && !isSelfHostedEndpoint(pushGatewayUrl)) ||
        !/^[\x21-\x7e]+$/.test(clientId)
      ) {
        throw new Error('Invalid cloud server')
      }
      return {
        arg: JSON.stringify(settings),
        detail: `Auth: ${authServerUrl}\nRelay: ${relayDirectorUrl}\nPush: ${pushGatewayUrl ?? 'off'}\nClient ID: ${clientId}`
      }
    }
    case 'account.start':
    case 'account.out': {
      const config = getOrcaCloudAuthConfig()
      if (arg || !config.configured) {
        throw new Error('No configured account server')
      }
      const { apiBaseUrl, authorizeEndpoint, logoutEndpoint } = config.config
      const target = op === 'account.start' ? authorizeEndpoint : logoutEndpoint
      if (!isSelfHostedEndpoint(apiBaseUrl) || !isSelfHostedEndpoint(target)) {
        throw new Error('Invalid account server')
      }
      return { arg, detail: `Server: ${apiBaseUrl}\n${target}` }
    }
    case 'settings.proxyManual':
      return { arg, detail: previewManualProxy(arg) }
    case 'settings.proxyTest': {
      const origin = previewProxyTarget(arg)
      return {
        arg: origin,
        detail: `Send a HEAD request from this Mac to ${origin}/ using the current proxy settings? Redirects will not be followed.`
      }
    }
    case 'settings.proxy':
      return { arg, detail: previewMygoProxy(store, arg) }
    case 'pairing.runtimeUrl': {
      const request = parseRuntimePairingShareOptions(arg)
      return {
        arg: JSON.stringify(request),
        detail: `Anyone with the link can run commands as you on this computer until revoked.\nAddress: ${request.address ?? 'automatic'}\nReach: ${request.reach ?? 'network'}`
      }
    }
    case 'pairing.revokeAccess': {
      if (!arg || arg.length > 256 || !/^[\x21-\x7e]+$/.test(arg)) {
        throw new Error('Invalid shared access grant')
      }
      return { arg, detail: `Revoke shared runtime access for device:\n${arg}` }
    }
    case 'relay.import': {
      const { invite, ownerKey } = inspectRelayInvite(device, arg)
      return {
        arg,
        ownerKey,
        detail: `Relay: ${invite.relay.directorUrl}\nHost: ${invite.relay.relayHostId}\nFingerprint: ${runtimeHostKeyFingerprint(invite.publicKeyB64)}\nDevice: ${invite.pairedDeviceId}`
      }
    }
    case 'relay.forget': {
      const identity = inspectStoredRelay(device, arg)
      return {
        arg,
        identity,
        detail: `Host: ${arg}\nFingerprint: ${runtimeHostKeyFingerprint(identity.hostPublicKeyB64)}`
      }
    }
    case 'relay.forward':
    case 'relay.stopForward': {
      const spec =
        op === 'relay.forward' ? forwardSpec.parse(JSON.parse(arg)) : forwardToStop(device, arg)
      if (!spec) {
        throw new Error('Unknown forward')
      }
      const remote = spec.remoteHost === '::1' ? '[::1]' : spec.remoteHost
      return {
        arg: op === 'relay.forward' ? JSON.stringify(spec) : arg,
        detail: `${relayTarget(device, spec.environmentId)}\n127.0.0.1:${spec.localPort || 'automatic'} → ${remote}:${spec.remotePort}${op === 'relay.forward' ? '\nSave and restore this local port after restart or reconnect.' : '\nRemove this saved forward.'}`
      }
    }
    default:
      throw new Error('Unknown desktop change')
  }
}

function relayTarget(device: string, id: string) {
  const key = relayConnection(device, id).hostPublicKeyB64
  return `Host: ${id}\nFingerprint: ${runtimeHostKeyFingerprint(key)}`
}

// A socket owns at most one confirmation. The native dialog never receives the invitation token.
export function createMygoApproval(store: Store) {
  let pending:
    | {
        ticket: string
        device: string
        op: string
        change: ReturnType<typeof describeChange>
        expires: number
      }
    | undefined
  return {
    required: (op: string) => changes.has(op),
    preview(device: string, input: string) {
      pending = undefined
      const { op, arg } = JSON.parse(input)
      if (!changes.has(op) || typeof arg !== 'string' || arg.length > 8192) {
        throw new Error('Invalid desktop change')
      }
      const change = describeChange(store, device, op, arg)
      const ticket = randomUUID()
      const preview = boundedDesktopResponse({ ticket, detail: change.detail })
      pending = { ticket, device, op, change, expires: performance.now() + 120000 }
      return preview
    },
    consume(device: string, ticket: string) {
      const saved = pending
      pending = undefined
      if (
        !saved ||
        saved.device !== device ||
        saved.ticket !== ticket ||
        saved.expires <= performance.now()
      ) {
        throw new Error('Missing or expired desktop confirmation')
      }
      const { op, change } = saved
      const revalidate = () => {
        const current = describeChange(store, device, op, change.arg)
        if (
          JSON.stringify(current) !== JSON.stringify(change) ||
          saved.expires <= performance.now()
        ) {
          throw new Error('Desktop change no longer matches confirmation')
        }
      }
      revalidate()
      return { op, arg: change.arg, revalidate }
    }
  }
}
