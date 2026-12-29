import { runProcess, runProcessSync } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { isIP } from 'node:net'
import { matchesProxyBypassRules } from '../../shared/network/proxy-bypass-rules'
import {
  buildConfiguredProxyEnv,
  firstNonEmptyEnv,
  normalizeProxyUrl,
  normalizeNoProxyRules,
  PROXY_BYPASS_RULES_MAX_LENGTH,
  PROXY_ENVIRONMENT_KEYS,
  PROXY_URL_MAX_LENGTH,
  withDefaultHttpProxyScheme,
  type NetworkProxySettings
} from '../../shared/network/network-proxy'
import { readNetworkProxySettings } from './network-proxy-settings-source'

const socksFallback = Symbol('macOS SOCKS fallback')
type Env = Readonly<Record<string, string | undefined>> & { [socksFallback]?: true }
const loopback = ['localhost', '127.0.0.1', '::1']
const invalidSystem = 'Invalid macOS proxy configuration. Check Network settings.'

export class ProxySettingsError extends Error {}

export function parseMacSystemProxy(output: string): Env {
  const lines = output
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
  if (lines.shift() !== '<dictionary> {' || lines.pop() !== '}') {
    throw new ProxySettingsError(invalidSystem)
  }
  const values = new Map<string, string>()
  const exceptions: string[] = []
  let depth = 0
  let inExceptions = false
  for (const line of lines) {
    if (line === '}') {
      if (--depth < 0) {
        throw new ProxySettingsError(invalidSystem)
      }
      if (!depth) {
        inExceptions = false
      }
      continue
    }
    const match = /^([^\s]+)\s+:\s*(.*)$/.exec(line)
    if (!match) {
      throw new ProxySettingsError(invalidSystem)
    }
    const [, key, value] = match
    if (depth === 0) {
      if (values.has(key)) {
        throw new ProxySettingsError(invalidSystem)
      }
      values.set(key, value)
      if (key === 'ExceptionsList') {
        if (value !== '<array> {') {
          throw new ProxySettingsError(invalidSystem)
        }
        inExceptions = true
      }
    } else if (inExceptions) {
      if (!/^\d+$/.test(key) || !value || /[\s,;@{}]/.test(value)) {
        throw new ProxySettingsError(invalidSystem)
      }
      exceptions.push(value.replace(/^\*\./, '.'))
    }
    if (/^<(dictionary|array)> \{$/.test(value)) {
      depth++
    }
  }
  if (depth !== 0) {
    throw new ProxySettingsError(invalidSystem)
  }
  function enabled(key: string): boolean {
    const value = values.get(key) ?? '0'
    if (value !== '1' && value !== '0') {
      throw new ProxySettingsError(invalidSystem)
    }
    return value === '1'
  }
  if (enabled('ProxyAutoConfigEnable') || enabled('ProxyAutoDiscoveryEnable')) {
    throw new ProxySettingsError(
      'Dynamic PAC proxies are unsupported. Select a static HTTP or manual proxy.'
    )
  }
  if (enabled('ExcludeSimpleHostnames')) {
    exceptions.push('<local>')
  }
  const env: Record<string, string> = { no_proxy: exceptions.join(',') }
  for (const scheme of ['HTTP', 'HTTPS']) {
    if (!enabled(`${scheme}Enable`)) {
      continue
    }
    const host = values.get(`${scheme}Proxy`) ?? ''
    const port = values.get(`${scheme}Port`) ?? ''
    if (
      (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(host) && !isIP(host)) ||
      !/^\d{1,5}$/.test(port) ||
      Number(port) < 1 ||
      Number(port) > 65535
    ) {
      throw new ProxySettingsError(invalidSystem)
    }
    env[`${scheme}_PROXY`] = `http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`
  }
  if (enabled('SOCKSEnable') && (!env.HTTP_PROXY || !env.HTTPS_PROXY)) {
    if (!env.HTTP_PROXY && !env.HTTPS_PROXY) {
      throw new ProxySettingsError(
        'SOCKS-only system proxies are unsupported. Select an HTTP proxy.'
      )
    }
    return { ...env, [socksFallback]: true }
  }
  return env
}

const macProxyQuery: ProcessSpec = {
  program: '/usr/sbin/scutil',
  args: ['--proxy'],
  timeoutMs: 1500,
  maxOutputBytes: 65536,
  killOnOutputLimit: true,
  stdio: ['ignore', 'pipe', 'ignore']
}

function proxyLookupFailed(): never {
  throw new ProxySettingsError('Could not read macOS system proxy settings.')
}

function parseProxyResult(result: ProcessResult): Env {
  if (result.timedOut) {
    throw new ProxySettingsError('macOS proxy lookup timed out.')
  }
  if (result.code !== 0 || result.outputTruncated) {
    proxyLookupFailed()
  }
  return parseMacSystemProxy(result.stdout)
}

export function readSystemProxy(): Env {
  if (process.platform !== 'darwin') {
    return {}
  }
  let result: ProcessResult
  try {
    result = runProcessSync(macProxyQuery)
  } catch {
    proxyLookupFailed()
  }
  return parseProxyResult(result)
}

export async function readSystemProxyAsync(): Promise<Env> {
  if (process.platform !== 'darwin') {
    return {}
  }
  return parseProxyResult(await runProcess(macProxyQuery).catch(proxyLookupFailed))
}

function proxyValue(env: Env, key: string): string | null {
  return firstNonEmptyEnv(env, [key.toLowerCase(), key])
}

function httpProxy(raw: string): string {
  const result = normalizeProxyUrl(withDefaultHttpProxyScheme(raw))
  if (
    !result.ok ||
    result.value.length > PROXY_URL_MAX_LENGTH ||
    !/^https?:\/\//.test(result.value) ||
    new URL(result.value).port === '0'
  ) {
    throw new ProxySettingsError('Invalid or unsupported proxy. Configure an HTTP or HTTPS proxy.')
  }
  return result.value
}

function checkBypassLength(value: string): string {
  if (value.length > PROXY_BYPASS_RULES_MAX_LENGTH) {
    throw new ProxySettingsError('Proxy bypass rules are too long.')
  }
  return value
}

function noProxyValue(rules: string[]): string {
  // curl recognizes the wildcard only when it is the entire value.
  return rules.includes('*')
    ? '*'
    : checkBypassLength([...new Set([...loopback, ...rules])].join(','))
}

export function executionHostProxy(
  ...args: Parameters<typeof executionHostRequestProxy>
): Record<string, string> {
  return executionHostRequestProxy(...args)()
}

export function executionHostRequestProxy(
  settings: NetworkProxySettings | null = readNetworkProxySettings(),
  overrides: readonly Env[] = [],
  inherited: Env = process.env,
  system: () => Env = readSystemProxy
): (target?: URL) => Record<string, string> {
  const mode = settings?.hostProxyMode ?? (settings?.httpProxyUrl?.trim() ? 'manual' : 'system')
  if (mode === 'disabled') {
    return () => ({})
  }
  const sources = [...overrides]
  if (mode === 'manual') {
    if (!settings?.httpProxyUrl?.trim()) {
      throw new ProxySettingsError('Manual proxy URL is required.')
    }
    sources.push({
      ALL_PROXY: httpProxy(settings.httpProxyUrl),
      NO_PROXY: settings.httpProxyBypassRules ?? ''
    })
  } else if (mode !== 'system') {
    throw new ProxySettingsError('Invalid host proxy mode.')
  }
  sources.push(inherited)
  return (target) => {
    const secure = target?.protocol === 'https:' || target?.protocol === 'wss:'
    const keys = target ? [secure ? 'HTTPS_PROXY' : 'HTTP_PROXY'] : ['HTTP_PROXY', 'HTTPS_PROXY']
    const env: Record<string, string> = {}
    let bypass: string[] | undefined
    let fallback: Env | undefined
    let selectedGeneralProxy = false
    for (const key of keys) {
      const source =
        sources.find((layer) => proxyValue(layer, key) || proxyValue(layer, 'ALL_PROXY')) ??
        (fallback ??= system())
      const specific = proxyValue(source, key)
      const raw = specific ?? proxyValue(source, 'ALL_PROXY')
      if (!raw && !source[socksFallback]) {
        continue
      }
      // A launch override may restrict or replace a profile's exceptions, never the reverse.
      const rules =
        overrides.find(
          (layer) =>
            layer === source || layer.no_proxy !== undefined || layer.NO_PROXY !== undefined
        ) ?? source
      const bypassRules = (rules.no_proxy ?? rules.NO_PROXY ?? '').trim()
      const selected = normalizeNoProxyRules(checkBypassLength(bypassRules))
        .split(';')
        .filter((rule) => rule && rule.toLowerCase() !== '<-loopback>')
      const value = noProxyValue(selected)
      if (!raw) {
        if (
          target &&
          matchesProxyBypassRules(
            { host: target.hostname, port: Number(target.port || (secure ? 443 : 80)) },
            normalizeNoProxyRules(value),
            'no-proxy'
          )
        ) {
          return {}
        }
        throw new ProxySettingsError(
          `SOCKS fallback for ${key} is unsupported. Select an HTTP proxy.`
        )
      }
      selectedGeneralProxy ||= !specific
      env[key] = env[key.toLowerCase()] = httpProxy(raw)
      // Children share one NO_PROXY. Never widen one route using another source's exceptions.
      if (bypass) {
        bypass = bypass.filter((rule) => selected.includes(rule))
        env.NO_PROXY = env.no_proxy = noProxyValue(bypass)
      } else {
        bypass = selected
        env.NO_PROXY = env.no_proxy = value
      }
    }
    if (selectedGeneralProxy && env.HTTP_PROXY && env.HTTP_PROXY === env.HTTPS_PROXY) {
      env.ALL_PROXY = env.all_proxy = env.HTTP_PROXY
    }
    return env
  }
}

export function applyHostProxy(
  env: Record<string, string | undefined>,
  settings = readNetworkProxySettings(),
  overrides: readonly Env[] = []
): void {
  const proxy = executionHostProxy(settings, overrides)
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    delete env[key]
  }
  Object.assign(env, proxy)
}

export function applyPtyProxy(env: Record<string, string>, settings?: NetworkProxySettings): void {
  if (process.env.ORCA_SELF_HOSTED === '1') {
    applyHostProxy(env, settings, [env])
  } else {
    Object.assign(env, buildConfiguredProxyEnv(settings))
  }
}
