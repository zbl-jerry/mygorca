import * as z from 'zod'
import { permittedHost } from '../transport/self-hosted-endpoint'
import type { AppUpdateSource } from './app-update-source'
import { privateAndroidUpdateFetch } from './private-android-update-fetch'

const manifestSchema = z.strictObject({ versionCode: z.int().positive().max(2100000000) })

const githubReleasesSchema = z.array(
  z.looseObject({
    draft: z.boolean(),
    prerelease: z.boolean(),
    html_url: z.string(),
    assets: z.array(
      z.looseObject({
        name: z.string(),
        browser_download_url: z.string()
      })
    )
  })
)

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const MYGORCA_APK_PATTERN = /^Mygorca-(\d+(?:\.\d+)*)-(\d{1,10})(-fcm)?\.apk$/
const GITHUB_VERSION_LABEL_PATTERN = /^\d+(?:\.\d+)* \((\d{1,10})\)$/

export function isValidSelfHostedGithubRepo(repo: unknown): repo is string {
  return (
    typeof repo === 'string' &&
    GITHUB_REPO_PATTERN.test(repo) &&
    repo.toLowerCase() !== 'stablyai/orca'
  )
}

export function isAllowedGithubReleaseUrl(url: string, repo: string): boolean {
  return (
    url.startsWith(`https://github.com/${repo}/releases/download/`) ||
    url.startsWith(`https://github.com/${repo}/releases/tag/`)
  )
}

export function githubReleaseAndroidUpdateSource(
  repo: unknown,
  useFcm = false,
  fetchImpl: typeof fetch = fetch
): AppUpdateSource | null {
  if (!isValidSelfHostedGithubRepo(repo)) {
    return null
  }
  const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=5`
  return {
    async check(installed, signal) {
      const response = await fetchImpl(apiUrl, {
        signal,
        credentials: 'omit',
        headers: { Accept: 'application/vnd.github+json' }
      })
      if (!response.ok) {
        throw new Error(`GitHub releases HTTP ${response.status}`)
      }
      const releases = githubReleasesSchema.parse(await response.json())
      for (const release of releases) {
        if (release.draft || release.prerelease) {
          continue
        }
        const matched = release.assets
          .map((asset) => ({ asset, match: MYGORCA_APK_PATTERN.exec(asset.name) }))
          .find(
            ({ asset, match }) =>
              match !== null &&
              Boolean(match[3]) === useFcm &&
              isAllowedGithubReleaseUrl(asset.browser_download_url, repo)
          )
        if (!matched || !matched.match) {
          continue
        }
        const [, appVersion, versionCodeText] = matched.match
        const versionCode = Number(versionCodeText)
        if (versionCode <= 0 || versionCode > 2100000000) {
          continue
        }
        return versionCode > Number(installed)
          ? {
              kind: 'available',
              version: `${appVersion} (${versionCode})`,
              url: matched.asset.browser_download_url
            }
          : { kind: 'current' }
      }
      return { kind: 'current' }
    },
    isAvailable({ version, url }, installed) {
      const match = GITHUB_VERSION_LABEL_PATTERN.exec(version)
      return (
        match !== null &&
        Number(match[1]) > Number(installed) &&
        isAllowedGithubReleaseUrl(url, repo)
      )
    }
  }
}

async function request(url: string, signal: AbortSignal) {
  const fetchImpl = await privateAndroidUpdateFetch()
  const response = await fetchImpl(url, { signal, credentials: 'omit', redirect: 'error' })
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
