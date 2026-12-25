import { isSelfHostedEndpoint } from '../../../shared/network/cloud-service-url'
import { createRoutedWebSocketAgentSelector } from '../../network/websocket-proxy-route'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { createNodeRelayClientPlatform } from '../../../shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { resolveRelayEndpoint } from '../../../shared/remote-runtime/relay/client/relay-director-resolve'

export const desktopRelayPlatform = createNodeRelayClientPlatform(
  createRoutedWebSocketAgentSelector()
)

export const resolveDesktopRelay: typeof resolveRelayEndpoint = async (args) => {
  const director = args.relay.directorUrl
  if (
    director !== args.relay.cellUrl ||
    !isSelfHostedEndpoint(director) ||
    new URL(director).origin !== director
  ) {
    throw new Error('Untrusted Relay director')
  }
  const resolved = await resolveRelayEndpoint({
    ...args,
    fetchImpl: (url, init) =>
      (args.fetchImpl ?? mainSessionFetch)(url, { ...init, redirect: 'error' })
  })
  if (resolved.cellUrl !== director) {
    throw new Error('Relay cell must match the original director')
  }
  return resolved
}
