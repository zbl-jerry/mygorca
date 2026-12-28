import { isStableMissingGitRemoteError } from '../../git/remotes/stable-missing-git-remote-error'
import { isSelfHostedBuild } from '../../../shared/self-hosted/feature-policy'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import {
  withGitHubRepoExecution,
  ghRepoExecOptions,
  getRemoteUrlForRepo,
  githubRepoContext,
  type GitHubRemoteIdentityProbeOptions,
  type LocalGitExecOptions
} from './github-repository-identity'

import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '../../../shared/github/repositories/repository-identity-key'

import { canDelegateGitHubHost } from './github-host-auth-inventory'
import { isGitHubHostAuthenticated } from './github-enterprise-repository'
import { githubHostExecOptions } from './github-repository-host'
import {
  isValidGitHubApiRepository,
  type GitHubApiRepositoryResolution
} from './github-api-repository-validation'
import {
  _resetOriginGitHubApiRepositoryCache,
  getGitHubApiRepositoryForRemote,
  getGitHubApiRepositoryForRemoteUrl,
  getOriginGitHubApiRepository
} from './github-api-repository-remote-probe'
export type GitHubRepoExecOptions = ReturnType<typeof ghRepoExecOptions> & {
  host?: string
  env?: NodeJS.ProcessEnv
}
export type GitHubRepoExecution = {
  ownerRepo: GitHubApiRepository | null
  ghOptions: GitHubRepoExecOptions
}

/** Hosted mirror of getIssueOwnerRepo: issues prefer `upstream` over `origin`. */
export async function getIssueGitHubApiRepository(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  ...probe: [] | [GitHubRemoteIdentityProbeOptions]
): Promise<GitHubApiRepository | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const originPromise = getOriginGitHubApiRepository(
      repoPath,
      connectionId,
      localGitOptions,
      ...probe
    ).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason })
    )
    const upstream = await getGitHubApiRepositoryForRemote(
      repoPath,
      'upstream',
      connectionId,
      localGitOptions,
      ...probe
    )
    if (upstream) {
      return upstream
    }
    const origin = await originPromise
    if (origin.status === 'rejected') {
      throw origin.reason
    }
    return origin.value
  })
}

export type GitHubApiRepositoryCandidates = {
  candidates: GitHubApiRepository[]
  headRepo: GitHubApiRepository | null
}

/** Hosted mirror of resolvePRRepositoryCandidates: upstream first, then origin. */
export async function resolveGitHubApiRepositoryCandidates(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubApiRepositoryCandidates> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const originPromise = getOriginGitHubApiRepository(repoPath, connectionId, localGitOptions, {
      requireVerifiedSshProbe: true
    }).then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason })
    )
    const [upstream, originResult] = await Promise.all([
      getGitHubApiRepositoryForRemote(repoPath, 'upstream', connectionId, localGitOptions, {
        requireVerifiedSshProbe: true
      }),
      originPromise
    ])
    if (originResult.status === 'rejected') {
      throw originResult.reason
    }
    const origin = originResult.value
    const seen = new Set<string>()
    const candidates: GitHubApiRepository[] = []
    for (const candidate of [upstream, origin]) {
      if (!candidate) {
        continue
      }
      const key = githubRepoIdentityKey(candidate)
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      candidates.push(candidate)
    }
    return { candidates, headRepo: origin }
  })
}

export type ResolvedGitHubApiRepositorySource = {
  source: GitHubApiRepository | null
  /** True when explicit upstream is gone and resolver fell back to origin. */
  fellBack: boolean
}

export async function resolveIssueGitHubApiRepositorySource(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  ...probe: [] | [GitHubRemoteIdentityProbeOptions]
): Promise<ResolvedGitHubApiRepositorySource> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    if (preference === 'upstream') {
      const upstream = await getGitHubApiRepositoryForRemote(
        repoPath,
        'upstream',
        connectionId,
        localGitOptions,
        ...probe
      )
      if (upstream) {
        return { source: upstream, fellBack: false }
      }
      const origin = await getOriginGitHubApiRepository(
        repoPath,
        connectionId,
        localGitOptions,
        ...probe
      )
      return { source: origin, fellBack: origin !== null }
    }
    if (preference === 'origin') {
      return {
        source: await getOriginGitHubApiRepository(
          repoPath,
          connectionId,
          localGitOptions,
          ...probe
        ),
        fellBack: false
      }
    }
    return {
      source: await getIssueGitHubApiRepository(repoPath, connectionId, localGitOptions, ...probe),
      fellBack: false
    }
  })
}

// For writes, an unverified upstream is not a missing upstream.
export function resolveIssueWriteExecution(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  target?: GitHubApiRepository | null
): Promise<GitHubRepoExecution> {
  return resolveGitHubRepoExecution(
    repoPath,
    async () => {
      if (target?.host) {
        return target
      }
      if (!isSelfHostedBuild()) {
        if (target) {
          return target
        }
        const selection = await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
        return selection.source
      }
      const context = githubRepoContext(repoPath, connectionId, localGitOptions)
      const automatic = !preference || preference === 'auto'
      const url = await getRemoteUrlForRepo(context, automatic ? 'upstream' : preference).catch(
        (error: unknown) =>
          automatic && isStableMissingGitRemoteError(error)
            ? getRemoteUrlForRepo(context, 'origin').catch(() => null)
            : null
      )
      if (!url) {
        return null
      }
      const source = await getGitHubApiRepositoryForRemoteUrl(
        repoPath,
        url,
        connectionId,
        localGitOptions,
        { requireVerifiedProbe: true }
      ).catch(() => null)
      if (
        target &&
        source &&
        githubRepoIdentityKey({ ...target, host: source.host }) !== githubRepoIdentityKey(source)
      ) {
        return null
      }
      return source
    },
    connectionId,
    localGitOptions
  )
}

export async function resolveGitHubApiRepository(
  repoPath: string,
  repository?: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubApiRepository | null> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    if (repository && !isValidGitHubApiRepository(repository)) {
      return null
    }
    if (repository?.host) {
      const host = repository.host.trim().toLowerCase()
      if (!host) {
        return null
      }
      if (isDefaultGitHubHost(host) || canDelegateGitHubHost(host)) {
        return { ...repository, host }
      }
      // Verify supplied hosts against local auth inventory before giving them ambient Enterprise credentials.
      const authenticated = await isGitHubHostAuthenticated(
        host,
        repoPath,
        connectionId,
        localGitOptions
      )
      return authenticated ? { ...repository, host } : null
    }
    const originRepository = await getOriginGitHubApiRepository(
      repoPath,
      connectionId,
      localGitOptions
    )
    if (!repository) {
      return originRepository
    }
    // Older clients omit host; resolved origin supplies it for fork-base slugs on the same server.
    if (originRepository?.host) {
      return { ...repository, host: originRepository.host }
    }
    // Host-less calls could follow ambient GH_HOST; only resolved origin can supply the legacy host.
    return null
  })
}

export async function resolveGitHubRepoExecution(
  repoPath: string,
  repository?: GitHubApiRepositoryResolution,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  expectedGhAccount?: GhAccountBinding | null
): Promise<GitHubRepoExecution> {
  return withGitHubRepoExecution(
    repoPath,
    connectionId,
    localGitOptions,
    async () => {
      // Retain upstream-first issue resolution with the same host-pinned execution options.
      const requestedRepository = typeof repository === 'function' ? await repository() : repository
      // Preserve authoritative nulls instead of replacing them with origin.
      const ownerRepo =
        typeof repository === 'function' && !requestedRepository
          ? null
          : await resolveGitHubApiRepository(
              repoPath,
              requestedRepository,
              connectionId,
              localGitOptions
            )
      return {
        ownerRepo,
        ghOptions: {
          ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
          ...githubHostExecOptions(ownerRepo)
        }
      }
    },
    expectedGhAccount
  )
}
