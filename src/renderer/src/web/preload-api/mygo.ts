type MygoWindow = Window & {
  mygo?: { call: <T>(method: string, op: string, arg: string) => Promise<T> }
}

export function hasMygo(): boolean {
  return typeof window !== 'undefined' && window === window.top && !!(window as MygoWindow).mygo
}

export async function invokeMygo<T>(op: string, arg = ''): Promise<T> {
  const bridge = (window as MygoWindow).mygo
  if (!bridge || window !== window.top) {
    throw new Error('Desktop bridge unavailable')
  }
  return bridge.call<T>('Desktop.Invoke', op, arg)
}

export function isMygoLocalEndpoint(endpoint: string): boolean {
  const { protocol, hostname, port, pathname, host } = window.location
  return (
    protocol === 'http:' &&
    hostname === '127.0.0.1' &&
    !!port &&
    pathname === '/web-index.html' &&
    endpoint === `ws://${host}`
  )
}

export function isMygoLocalRuntimeEnvironment(
  environment: { endpoints?: readonly { endpoint: string }[] } | null | undefined
): boolean {
  return (
    hasMygo() &&
    Boolean(environment?.endpoints?.some((entry) => isMygoLocalEndpoint(entry.endpoint)))
  )
}
