import { isSelfHostedBuild } from '../../../../shared/self-hosted/feature-policy'
import type { GitHubViewer } from '../../../../shared/github/pull-requests/pull-request-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { acquire, release } from '../../execution/github-operation-slots'
/** Use the bounded runner so failed viewer probes return null without stranding a GitHub admission slot. */
export async function getAuthenticatedViewer(): Promise<GitHubViewer | null> {
  if (isSelfHostedBuild()) {
    return null
  }
  await acquire()
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', 'user', '--jq', '{login: .login, email: .email}'],
      { encoding: 'utf-8' }
    )
    const viewer = JSON.parse(stdout) as { login?: string; email?: string | null }
    if (!viewer.login?.trim()) {
      return null
    }
    return {
      login: viewer.login.trim(),
      email: viewer.email?.trim() || null
    }
  } catch {
    return null
  } finally {
    release()
  }
}

/** gh keys --cache by token, so a switched account never gets the old login. */
export async function readViewerLogin(
  ghOptions: Parameters<typeof ghExecFileAsync>[1],
  userRefresh = false
): Promise<string | null> {
  // REST lacks viewerDidAuthor. Only an explicit Refresh may recover a lost comment receipt.
  if (isSelfHostedBuild() && (!userRefresh || !ghOptions?.host)) {
    return null
  }
  if (repositoryRateLimitGuard(ghOptions, 'core', ghOptions).blocked) {
    return null
  }
  noteRepositoryRateLimitSpend(ghOptions, 'core', 1, ghOptions)
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', '--cache', '60s', 'user', '--jq', '.login'],
      ghOptions
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}
