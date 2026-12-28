import { isSelfHostedBuild } from '../../shared/self-hosted/feature-policy'
import { stat } from 'node:fs/promises'

// Only definite absence permits usage to sample a direct login.
export async function probeAntigravityUsageVault(
  path: string
): Promise<{ status: 'present' | 'missing' } | { status: 'error'; error: unknown }> {
  if (isSelfHostedBuild()) {
    return { status: 'error', error: new Error('Antigravity account access is disabled.') }
  }
  try {
    await stat(path)
    return { status: 'present' }
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return { status: 'missing' }
    }
    return { status: 'error', error }
  }
}
