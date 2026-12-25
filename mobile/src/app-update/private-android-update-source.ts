import * as z from 'zod'
import { permittedHost } from '../transport/self-hosted-endpoint'
import type { AppUpdateSource } from './app-update-source'

const manifestSchema = z.strictObject({ versionCode: z.int().positive().max(2100000000) })

async function request(url: string, signal: AbortSignal) {
  const { fetch } = await import('expo/fetch')
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  if (response.status !== 200 || response.redirected || response.url !== url) {
    throw new Error('Unexpected Android update response')
  }
  return response
}

export function privateAndroidUpdateSource(endpoint: unknown): AppUpdateSource | null {
  if (typeof endpoint !== 'string' || !permittedHost(endpoint, 'https:') || /[?#]/.test(endpoint)) {
    return null
  }
  const apk = (version: string) => new URL(`Mygorca-${version}.apk`, endpoint).href
  return {
    async check(installed, signal) {
      const response = await request(endpoint, signal)
      const { versionCode } = manifestSchema.parse(await response.json())
      const version = String(versionCode)
      return versionCode > Number(installed)
        ? { kind: 'available', version, url: apk(version) }
        : { kind: 'current' }
    },
    isAvailable({ version, url }, installed) {
      return (
        /^\d{1,10}$/.test(version) && Number(version) > Number(installed) && url === apk(version)
      )
    }
  }
}

export async function savePrivateApk(url: string, version: string): Promise<boolean> {
  const { Directory } = await import('expo-file-system')
  const folder = await Directory.pickDirectoryAsync().catch(() => null)
  if (!folder) {
    return false
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 300000)
  try {
    const { body } = await request(url, controller.signal)
    if (!body) {
      throw new Error('Missing APK')
    }
    const file = folder.createFile(
      `Mygorca-${version}.apk`,
      'application/vnd.android.package-archive'
    )
    try {
      await body.pipeTo(file.writableStream())
    } catch (error) {
      file.delete()
      throw error
    }
    return true
  } finally {
    clearTimeout(timeout)
    controller.abort()
  }
}
