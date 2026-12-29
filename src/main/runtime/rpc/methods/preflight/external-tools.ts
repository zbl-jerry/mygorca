import { runProcess } from '@orca/process-host'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

export async function detectExternalTools() {
  if (process.env.ORCA_SELF_HOSTED !== '1' || !['darwin', 'linux'].includes(process.platform)) {
    throw new Error('External tool detection unavailable')
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) {
      continue
    }
    const file = join(dir, 'cua-driver')
    try {
      if (!(await stat(file)).isFile()) {
        continue
      }
      await access(file, constants.X_OK)
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        ['ENOENT', 'ENOTDIR', 'EACCES'].includes(String(error.code))
      ) {
        continue
      }
      throw new Error('Cannot check Cua Driver')
    }
    try {
      const result = await runProcess({
        program: file,
        args: ['--version'],
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', ORCA_BACKGROUND_LAUNCH: '1' },
        timeoutMs: 2500,
        maxOutputBytes: 4096,
        killOnOutputLimit: true
      })
      if (result.timedOut || result.outputTruncated || result.code !== 0) {
        return { installed: true, version: null }
      }
      const version = /^(?:cua-driver\s+)?v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/i.exec(
        result.stdout.trim()
      )?.[1]
      return { installed: true, version: version ?? null }
    } catch {
      return { installed: true, version: null }
    }
  }
  return { installed: false, version: null }
}
