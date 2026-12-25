import { expect, it } from 'vitest'
import { selfHostedOperationDisabled } from './feature-policy'

it('denies built-in browser transports and their versioned capabilities while preserving port forwarding', () => {
  const allowed = [
    'bots.tools.connect',
    'bots.tools.finishSignIn',
    'bots.tools.signIn.start',
    'bots.tools.signIn.wait',
    'mcpServers.signIn',
    'mcpServers.signIn.start',
    'mcpServers.signIn.finish',
    'desktopBrowserBridge.attach',
    'desktopBrowserBridge.fileRead',
    'browser.desktopBridge.v1',
    'network.browserTunnel',
    'network.browserTunnel.executionHosts.v1',
    'network.browserTunnel.window.v2',
    'network.portForward',
    'network.portForward.v1'
  ].filter((method) => !selfHostedOperationDisabled(method))
  expect(allowed).toEqual(['network.portForward', 'network.portForward.v1'])
})
