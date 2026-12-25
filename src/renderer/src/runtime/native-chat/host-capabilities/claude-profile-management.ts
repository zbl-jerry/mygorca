import { hasMygo, isMygoLocalEndpoint, invokeMygo } from '@/web/preload-api/mygo'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export type ClaudeProfile = {
  id: string
  name: string
  enabled: boolean
  isDefault: boolean
  configured: boolean
  routeRevision: number
  route: Record<string, string>
  references: string[]
  running: string[]
}
export function isDesktopClaudeHost(environmentId: string) {
  if (!hasMygo()) {
    return false
  }
  const local = getActiveWebEnvironmentOrNull()
  return (
    local?.id === environmentId &&
    local.endpoints.length === 1 &&
    isMygoLocalEndpoint(local.endpoints[0].endpoint)
  )
}
export async function readDesktopClaudePages<T>(sessionIds?: readonly string[]): Promise<T[]> {
  let offset: number | null = 0
  let revision: string | undefined
  const chunks: string[] = []
  do {
    const page: { chunk: string; revision: string; next: number | null } = await invokeMygo(
      'claude.list',
      JSON.stringify({ offset, revision, sessionIds })
    )
    if (
      (revision !== undefined && revision !== page.revision) ||
      (page.next !== null && (!page.chunk || page.next !== offset + page.chunk.length))
    ) {
      throw new Error('Invalid Claude profile page')
    }
    chunks.push(page.chunk)
    revision = page.revision
    offset = page.next
  } while (offset !== null)
  return JSON.parse(chunks.join(''))
}

export function readProfiles(environmentId: string) {
  return isDesktopClaudeHost(environmentId)
    ? readDesktopClaudePages<ClaudeProfile>()
    : callRuntimeRpc<ClaudeProfile[]>(
        { kind: 'environment', environmentId },
        'claude.profiles.list'
      )
}
export async function editProfile(environmentId: string, command: unknown) {
  if (!isDesktopClaudeHost(environmentId)) {
    throw new Error('Local desktop required')
  }
  await invokeMygo('claude.edit', JSON.stringify(command))
}
