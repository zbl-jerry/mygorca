import { win32 as pathWin32 } from 'node:path'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { GH_TOKEN_ENV_KEYS } from '../../../shared/self-hosted/github-environment'
import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'

export const START_MARKER = '__ORCA_LOGIN_SHELL_ENV_START__'
export const END_MARKER = '__ORCA_LOGIN_SHELL_ENV_END__'

function powerShellEnvironmentDump(): string {
  const filter = isSelfHostedBuild()
    ? `Where-Object { $_.Key -notin @('${GH_TOKEN_ENV_KEYS.join("','")}') } | `
    : ''
  return [
    `$values = @{}; [Environment]::GetEnvironmentVariables().GetEnumerator() | ${filter}ForEach-Object { $values[[string]$_.Key] = [string]$_.Value };`,
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);',
    `[Console]::Write('${START_MARKER}');`,
    '[Console]::Write(($values | ConvertTo-Json -Compress));',
    `[Console]::Write('${END_MARKER}')`
  ].join(' ')
}

export function shellProbe(shell: string): string[] | null {
  if (process.platform !== 'win32') {
    const filter = isSelfHostedBuild()
      ? GH_TOKEN_ENV_KEYS.map((name) => ` -u ${name}`).join('')
      : ''
    const command = `printf '\\0${START_MARKER}\\0'; /usr/bin/env -0${filter}; printf '\\0${END_MARKER}\\0'`
    return ['-ilc', command]
  }
  if (resolveWindowsShellStartupFamily(shell) === 'posix') {
    // Git Bash's own env holds MSYS paths (/c/..., TEMP=/tmp); a native child sees the converted values native agents get.
    const encoded = Buffer.from(powerShellEnvironmentDump(), 'utf16le').toString('base64')
    return ['-ilc', `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`]
  }
  const basename = pathWin32.basename(shell).toLowerCase()
  if (basename !== 'powershell.exe' && basename !== 'pwsh.exe') {
    return null
  }
  return ['-NoLogo', '-Command', powerShellEnvironmentDump()]
}
