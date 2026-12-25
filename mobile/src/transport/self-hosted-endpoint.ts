import * as z from 'zod'
import { selfHosted } from '../distribution'

export function permittedHost(endpoint: string, protocol: 'wss:' | 'https:' = 'wss:'): boolean {
  if (!selfHosted) {
    return true
  }
  try {
    const url = new URL(endpoint)
    return (
      url.protocol === protocol &&
      !url.username &&
      !url.password &&
      !/(^|\.)(onorca|orca)\.dev\.*$/i.test(url.hostname)
    )
  } catch {
    return false
  }
}

export function requirePrivateEndpoint(
  endpoint: string,
  protocol: 'wss:' | 'https:' = 'wss:'
): void {
  if (!permittedHost(endpoint, protocol)) {
    throw new Error('Mygorca requires a private HTTPS/WSS endpoint')
  }
}

// Relay schemas supply canonical HTTPS origins, including any non-default port.
type RelayRoute = { directorUrl: string; cellUrl: string }

export function permittedRelayRoute(route: RelayRoute, directorUrl = route.directorUrl): boolean {
  return (
    !selfHosted ||
    (permittedHost(directorUrl, 'https:') &&
      route.directorUrl === directorUrl &&
      route.cellUrl === directorUrl)
  )
}

export function requirePrivateRelayRoute(route: RelayRoute, directorUrl = route.directorUrl): void {
  if (!permittedRelayRoute(route, directorUrl)) {
    throw new Error('Mygorca requires the relay cell to share the private HTTPS director origin')
  }
}

export const RelayIdentitySchema = z
  .object({ directorUrl: z.string().min(1), relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/) })
  .strict()

type RelayIdentity = z.infer<typeof RelayIdentitySchema>

export function relayIdentity({ directorUrl, relayHostId }: RelayIdentity): RelayIdentity {
  return { directorUrl, relayHostId }
}

export function matchesRelayIdentity(
  route: RelayRoute & RelayIdentity,
  pin: RelayIdentity | undefined
): boolean {
  return (
    !selfHosted ||
    (!!pin && route.relayHostId === pin.relayHostId && permittedRelayRoute(route, pin.directorUrl))
  )
}

export function requireBoundRelayRoute(
  route: RelayRoute & RelayIdentity,
  pin: RelayIdentity | undefined
): void {
  if (!matchesRelayIdentity(route, pin)) {
    throw new Error('Mygorca cannot verify the original Relay service. Pair this device again.')
  }
}
