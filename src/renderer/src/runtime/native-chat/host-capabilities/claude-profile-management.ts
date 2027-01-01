import { z } from 'zod'
import { hasMygo, isMygoLocalEndpoint, invokeMygo } from '@/web/mygo'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

import {
  route as routeSchema,
  recordedRoute,
  edit as commandSchema
} from '#shared/self-hosted/claude-profile'

export const ROUTE_FIELDS = routeSchema.keyof().options
export const API_KEY_ENV_FIELDS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const

const profileSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  configured: z.boolean(),
  routeRevision: z.number(),
  route: recordedRoute,
  apiKeyEnv: z.string().optional(),
  references: z.array(z.string()),
  running: z.array(z.string())
})
export type ClaudeProfile = z.infer<typeof profileSchema>

export type ClaudeProfileCommand = z.infer<typeof commandSchema>

export function parseClaudeRoute(route: unknown) {
  return routeSchema.safeParse(route).data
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

export async function readProfiles(environmentId: string) {
  const profiles = isDesktopClaudeHost(environmentId)
    ? await readDesktopClaudePages<unknown>()
    : await callRuntimeRpc<unknown>({ kind: 'environment', environmentId }, 'claude.profiles.list')
  return z.array(profileSchema).parse(profiles)
}
export async function editProfile(environmentId: string, command: ClaudeProfileCommand) {
  if (!isDesktopClaudeHost(environmentId)) {
    throw new Error('Local desktop required')
  }
  await invokeMygo('claude.edit', JSON.stringify(commandSchema.parse(command)))
}
