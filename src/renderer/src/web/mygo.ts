import {
  resolveWindowMaterial,
  type WindowMaterial,
  type WindowMaterialSettings
} from '#shared/app-lifecycle/windows/window-material'
import { getBrowserPlatform } from './preload-api/web-storage'

declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    mygo?: { call: <T>(method: string, op: string, arg: string) => Promise<T> }
    __MYGO_WINDOW_MATERIAL__?: unknown
    __MYGO_AWAKE__?: boolean
    __MYGO_HIDDEN_TITLEBAR__?: boolean
  }
}

export function hasMygo(): boolean {
  return typeof window !== 'undefined' && window === window.top && !!window.mygo
}

/** The MyGo shell hides the native title bar and draws its window controls over the page title bar. */
export function hasMygoHiddenTitleBar(): boolean {
  return hasMygo() && window.__MYGO_HIDDEN_TITLEBAR__ === true
}

/** Lets main.css collapse the traffic-light pad in full screen, where --mygo-titlebar-inset-left is 0px. */
export function applyMygoHiddenTitleBarToDocument(): void {
  if (hasMygoHiddenTitleBar()) {
    document.documentElement.dataset.mygoHiddenTitlebar = ''
  }
}

export function hasMygoAwake(): boolean {
  return hasMygo() && window.__MYGO_AWAKE__ === true
}

export function readMygoWindowMaterial(): WindowMaterial {
  if (!hasMygo()) {
    return 'off'
  }
  const value = window.__MYGO_WINDOW_MATERIAL__
  return value === 'translucent' || value === 'blur' ? value : 'off'
}

export function syncMygoWindowMaterial(
  settings: WindowMaterialSettings & { terminalBackgroundOpacity?: number }
): void {
  if (!hasMygo()) {
    return
  }
  const desired = resolveWindowMaterial(
    settings,
    { platform: getBrowserPlatform(), osRelease: '' },
    false
  )
  void invokeMygo<void>('window.saveMaterial', desired).catch(() => undefined)
}

export async function invokeMygo<T>(op: string, arg = ''): Promise<T> {
  const bridge = window.mygo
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
