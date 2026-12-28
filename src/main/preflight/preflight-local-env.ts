import { snapshotGhEnv } from '../../shared/self-hosted/github-environment'
import { isSelfHostedBuild } from '../../shared/self-hosted/feature-policy'
import {
  cachedPersistedWindowsPathSegments,
  mergePersistedWindowsPathAsync
} from '../pty/environment/windows-environment-path'
import { mergeWindowsPathSegments } from '../pty/environment/windows-path-segment-merge'
import { createWindowsAppPathSnapshot } from '../pty/environment/windows-app-path'
import {
  readGuestWindowsDriveMounts,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'

function stringOnlyProcessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

export async function buildLocalPreflightEnv(
  guestWindowsDriveMounts: readonly string[] = readGuestWindowsDriveMounts(),
  options?: { useCachedWindowsPathOnly?: boolean }
): Promise<Record<string, string> | undefined> {
  const source = isSelfHostedBuild() ? snapshotGhEnv() : process.env
  if (process.platform !== 'win32') {
    if (guestWindowsDriveMounts.length === 0) {
      return isSelfHostedBuild() ? stringOnlyProcessEnv(source) : undefined
    }
    // In a WSL guest, detection must find the Linux CLI, not a Windows shim on /mnt/<drive>.
    const env = stringOnlyProcessEnv(source)
    env.PATH = withoutWindowsDriveMountDirs(env.PATH ?? '', guestWindowsDriveMounts)
    return env
  }
  const env = createWindowsAppPathSnapshot(source, process.env)
  if (options?.useCachedWindowsPathOnly) {
    mergeWindowsPathSegments(env, cachedPersistedWindowsPathSegments(), 'win32', source)
  } else {
    // Repopulate once if cold/invalidated (e.g. WM_SETTINGCHANGE), otherwise merge persisted Windows PATH.
    await mergePersistedWindowsPathAsync(env)
  }
  return env
}
