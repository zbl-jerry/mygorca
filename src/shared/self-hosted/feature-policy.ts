export const SELF_HOSTED_POLICY_VERSION = 4

declare const MYGORCA_SELF_HOSTED: boolean
export function isSelfHostedBuild(): boolean {
  return (
    (typeof MYGORCA_SELF_HOSTED === 'boolean' && MYGORCA_SELF_HOSTED) ||
    (typeof process !== 'undefined' && process.env.ORCA_SELF_HOSTED === '1')
  )
}

const omittedSkills = new Set([
  'orca-computer-use',
  'computer-use',
  'browser-use',
  'orca-browser-use',
  'agent-browser',
  // The upstream recipe exports the host's GitHub token to the new machine.
  'orca-per-workspace-env'
])
export function bundledSkillAvailable({ name }: { name: string }): boolean {
  return !isSelfHostedBuild() || !omittedSkills.has(name)
}

const unavailableNamespaces = new Set([
  'accounts',
  'artifacts',
  'usage',
  'rateLimits',
  'browser',
  'desktopBrowserBridge',
  'computer',
  'speech',
  'telemetry',
  'feedback',
  'connectorCloud',
  'agentShare'
])
const unavailableOperations = new Set([
  'agentSession.accountUsage',
  'agentSession.cancelUsageLimitContinue',
  'agentSession.resumeUsageLimitContinue',
  'agentSession.signInEnv',
  'skills.share'
])

export function selfHostedOperationDisabled(method: string, params?: unknown): boolean {
  const [namespace, family] = method.split('.', 2)
  return (
    unavailableNamespaces.has(namespace) ||
    unavailableOperations.has(method) ||
    (namespace === 'network' && family === 'browserTunnel') ||
    (method === 'bots.create' && !!params && typeof params === 'object' && 'fromShare' in params) ||
    (namespace === 'mcpServers' && family === 'signIn') ||
    (namespace === 'bots' && (family === 'tools' || family === 'share' || family === 'teamShares'))
  )
}
