import { createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import {
  firstNonEmptyEnv,
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '#shared/network/network-proxy'
import {
  executionHostProxy,
  ProxySettingsError,
  readSystemProxyAsync
} from './execution-host-proxy'

export function validBypass(rule: string): boolean {
  return Boolean(isIP(rule)) || /^\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(rule)
}

export function describeHostProxy(settings: NetworkProxySettings): string {
  return readHostProxy(settings, process.env).status
}

// A process-local key keeps the change token opaque even for low-entropy proxy credentials.
const revisionKey = randomBytes(32)
export async function hostProxySnapshot(settings: NetworkProxySettings) {
  const inherited = Object.fromEntries(PROXY_ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]))
  const system =
    proxyMode(settings) === 'system' &&
    ['HTTP', 'HTTPS'].some((key) => !inheritsProxy(inherited, key))
      ? await readSystemProxyAsync().then(
          (value) => () => value,
          (error: unknown) => () => {
            throw error
          }
        )
      : () => ({})
  const { status, env } = readHostProxy(settings, inherited, system)
  const revision = createHmac('sha256', revisionKey)
    .update(JSON.stringify([status, env]))
    .digest('hex')
  return { status, revision }
}

function proxyMode(settings: NetworkProxySettings) {
  return settings.hostProxyMode ?? (settings.httpProxyUrl?.trim() ? 'manual' : 'system')
}

function inheritsProxy(env: NodeJS.ProcessEnv, key: string) {
  return [key, 'ALL'].some((protocol) =>
    firstNonEmptyEnv(env, [`${protocol.toLowerCase()}_proxy`, `${protocol}_PROXY`])
  )
}

function readHostProxy(
  settings: NetworkProxySettings,
  inherited: NodeJS.ProcessEnv,
  system?: Parameters<typeof executionHostProxy>[3]
): {
  status: string
  env?: Record<string, string>
} {
  const mode = proxyMode(settings)
  if (mode !== 'manual' && mode !== 'disabled' && mode !== 'system') {
    return { status: 'Invalid host proxy mode.' }
  }
  try {
    const env = executionHostProxy(settings, [], inherited, system)
    const lines = [`Mode: ${mode}`]
    for (const key of ['HTTP', 'HTTPS']) {
      const address = env[`${key}_PROXY`]
      const source = mode === 'system' && inheritsProxy(inherited, key) ? 'environment' : mode
      const proxy = address ? new URL(address) : null
      const auth = proxy?.username || proxy?.password ? ', authenticated' : ''
      lines.push(`${key}: ${proxy ? `${proxy.origin} (${source}${auth})` : 'direct'}`)
    }
    const rules = env.NO_PROXY?.split(',') ?? []
    if (rules.length) {
      lines.push(
        `Bypass: ${rules.map((rule) => (validBypass(rule) || rule === '*' || rule === '<local>' ? rule : '[hidden]')).join(', ')}`
      )
    }
    return { status: lines.join('\n'), env }
  } catch (error) {
    return {
      status: `Mode: ${mode}\nError: ${error instanceof ProxySettingsError ? error.message : 'Could not resolve proxy settings.'}`
    }
  }
}
