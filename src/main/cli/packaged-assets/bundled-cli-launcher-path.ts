import { join } from 'node:path'
import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'

// Why `orca-ide` on Linux: GNOME Orca ships /usr/bin/orca, so the CLI never claims that name.
export const LINUX_CLI_COMMAND_NAME = 'orca-ide'

// Keep path-only callers independent of cli-installer's Electron dependency.
export function getBundledLauncherPath(
  platform: NodeJS.Platform,
  resourcesPath: string
): string | null {
  if (isSelfHostedBuild()) {
    if (platform === 'darwin' || platform === 'linux') {
      return join(resourcesPath, 'bin', 'mygorca')
    }
    if (platform === 'win32') {
      return join(resourcesPath, 'bin', 'mygorca.exe')
    }
    return null
  }
  if (platform === 'darwin') {
    return join(resourcesPath, 'bin', 'orca')
  }
  if (platform === 'linux') {
    return join(resourcesPath, 'bin', LINUX_CLI_COMMAND_NAME)
  }
  if (platform === 'win32') {
    return join(resourcesPath, 'bin', 'orca.exe')
  }
  return null
}
