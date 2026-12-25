import {
  SELF_HOSTED_POLICY_VERSION,
  selfHostedOperationDisabled
} from '../../../src/shared/self-hosted/feature-policy.ts'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../../..')
function constants(file, names) {
  const source = readFileSync(join(root, file), 'utf8')
  return Object.fromEntries(
    names.map((name) => {
      const match = source.match(new RegExp(`^export const ${name} = ([0-9]+)$`, 'm'))
      if (!match) {
        throw new Error(`Check protocol declaration for ${name}`)
      }
      return [name, Number(match[1])]
    })
  )
}
export const sourceProtocols = {
  ...constants('src/shared/remote-runtime/protocol/protocol-version.ts', [
    'RUNTIME_PROTOCOL_VERSION',
    'MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION',
    'MIN_COMPATIBLE_RUNTIME_SERVER_VERSION'
  ]),
  ...constants('src/main/daemon/protocol/daemon-protocol-version.ts', ['PROTOCOL_VERSION']),
  ...constants('mobile/src/transport/connection/protocol-version.ts', [
    'MOBILE_PROTOCOL_VERSION',
    'MIN_COMPATIBLE_DESKTOP_VERSION'
  ]),
  SELF_HOSTED_POLICY_VERSION
}

const policyMethods = [
  'accounts.list',
  'agentSession.accountUsage',
  'agentSession.create',
  'artifacts.publish',
  'bots.share.publish',
  'browser.tabCreate',
  'computer.listApps',
  'bots.tools.connect',
  'bots.tools.finishSignIn',
  'bots.tools.signIn.start',
  'bots.tools.signIn.wait',
  'mcpServers.signIn',
  'mcpServers.signIn.start',
  'mcpServers.signIn.finish',
  'desktopBrowserBridge.attach',
  'network.browserTunnel',
  'network.portForward',
  'orcaAccount.signIn.start',
  'skills.discover',
  'skills.share',
  'speech.models.download',
  'terminal.create',
  'usage.call'
]

export const sourceRpcPolicy = Object.fromEntries(
  policyMethods.map((method) => [method, !selfHostedOperationDisabled(method)])
)
