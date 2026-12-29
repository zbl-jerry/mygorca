import { createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { firstNonEmptyEnv, type NetworkProxySettings } from '#shared/network/network-proxy'
import { executionHostProxy, ProxySettingsError } from './execution-host-proxy'

export function validBypass(rule: string): boolean {
  return Boolean(isIP(rule)) || /^\.?[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(rule)
}

export function describeHostProxy(settings: NetworkProxySettings): string {
  return readHostProxy(settings).status
}

// A process-local key keeps the change token opaque even for low-entropy proxy credentials.
const revisionKey = randomBytes(32)
export function hostProxySnapshot(settings: NetworkProxySettings) {
  const { status, env } = readHostProxy(settings)
  const revision = createHmac('sha256', revisionKey)
    .update(JSON.stringify([status, env]))
    .digest('hex')
  return { status, revision }
}

function readHostProxy(settings: NetworkProxySettings): {
  status: string
  env?: Record<string, string>
} {
  const mode = settings.hostProxyMode ?? (settings.httpProxyUrl?.trim() ? 'manual' : 'system')
  if (mode !== 'manual' && mode !== 'disabled' && mode !== 'system') {
    return { status: 'Invalid host proxy mode.' }
  }
  try {
    const env = executionHostProxy(settings)
    const lines = [`Mode: ${mode}`]
    for (const key of ['HTTP', 'HTTPS']) {
      const address = env[`${key}_PROXY`]
      const inherited = [key, 'ALL'].some((protocol) =>
        firstNonEmptyEnv(process.env, [`${protocol.toLowerCase()}_proxy`, `${protocol}_PROXY`])
      )
      const source = mode === 'system' && inherited ? 'environment' : mode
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
