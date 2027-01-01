import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { hostClaudeProfiles } from '../claude/claude-env-profiles'
import { edit } from '#shared/self-hosted/claude-profile'

export function desktopClaudeProfiles() {
  const profiles = hostClaudeProfiles()
  if (!profiles) {
    throw new Error('Claude profiles unavailable')
  }
  return profiles
}
const desktopResponseBytes = 60 * 1024

export function boundedDesktopResponse<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value)) > desktopResponseBytes) {
    throw new Error('Desktop response too large')
  }
  return value
}

export async function listDesktopClaude(arg: string, profiles = desktopClaudeProfiles()) {
  if (!arg) {
    return boundedDesktopResponse(await profiles.list())
  }
  const { offset, revision, sessionIds } = z
    .object({
      offset: z.number().int().nonnegative(),
      revision: z.string().optional(),
      sessionIds: z.array(z.string().min(1).max(256)).max(512).optional()
    })
    .strict()
    .parse(JSON.parse(arg))
  const json = JSON.stringify(sessionIds ? profiles.recovery(sessionIds) : await profiles.list())
  const snapshot = createHash('sha256').update(json).digest('hex')
  if (offset >= json.length || (offset && revision !== snapshot)) {
    throw new Error('Claude profile list changed')
  }
  // A single route or profile can span pages. Include JSON escaping and metadata in the budget.
  let end = Math.min(offset + desktopResponseBytes, json.length)
  for (;;) {
    if (/[\uD800-\uDBFF]/.test(json[end - 1])) {
      end--
    }
    const page = {
      chunk: json.slice(offset, end),
      revision: snapshot,
      next: end < json.length ? end : null
    }
    if (Buffer.byteLength(JSON.stringify(page)) <= desktopResponseBytes) {
      return page
    }
    end = offset + Math.floor((end - offset) / 2)
  }
}
export function desktopClaudeCommand(arg: string) {
  let input: unknown
  try {
    input = JSON.parse(arg)
  } catch {
    throw new Error('Invalid Claude command')
  }
  const parsed = edit.safeParse(input)
  if (!parsed.success) {
    throw new Error('Invalid Claude profile fields')
  }
  const cmd = parsed.data
  if (cmd.op === 'bind' && (cmd.terminalId || cmd.target !== 'chat')) {
    throw new Error('Use the host CLI for this operation')
  }
  return cmd
}
export function previewDesktopClaude(arg: string, profiles = desktopClaudeProfiles()) {
  const cmd = desktopClaudeCommand(arg)
  const revision = profiles.approvalRevision()
  const current = 'id' in cmd ? profiles.summaries().find((p) => p.id === cmd.id) : undefined
  if ('id' in cmd && cmd.id && !current) {
    throw new Error('Unknown Claude profile')
  }
  const previous = cmd.op === 'bind' ? profiles.recovery([cmd.targetId])[0] : undefined
  if (cmd.op === 'bind' && !previous) {
    throw new Error('Chat does not require recovery')
  }
  const redacted =
    'apiKey' in cmd && cmd.apiKey !== undefined ? { ...cmd, apiKey: '••••••••' } : cmd
  const detail = [
    `Claude Code: ${cmd.op}`,
    JSON.stringify(redacted),
    current &&
      `Profile: ${JSON.stringify(current.name)} v${current.routeRevision}\n${JSON.stringify(current.route)}`,
    cmd.op !== 'bind' &&
      cmd.op !== 'default' &&
      cmd.op !== 'delete' &&
      'Profile provider settings apply through environment variables. Default ~/.claude settings and system Claude CLI stay in use.',
    previous && `Previous binding: ${JSON.stringify(previous)}`,
    cmd.op === 'bind' && 'Restart this chat and send its history to the selected gateway?',
    cmd.op === 'delete' &&
      `Default: ${current?.isDefault}. References: ${JSON.stringify(current?.references)}`
  ]
    .filter(Boolean)
    .join('\n')
  if (profiles.approvalRevision() !== revision) {
    throw new Error('Claude profiles changed during preview')
  }
  return { arg: JSON.stringify(cmd), detail, revision }
}

export async function nativeClaudeMenu(
  op: 'claude.choices' | 'claude.default',
  arg: string,
  checkController: () => void
) {
  const profiles = desktopClaudeProfiles()
  if (op === 'claude.choices') {
    return boundedDesktopResponse(
      profiles
        .summaries()
        .filter((profile) => profile.configured && profile.enabled)
        .map(({ id, name, routeRevision, route, isDefault }) => ({
          id,
          name,
          routeRevision,
          gateway: new URL(route.ANTHROPIC_BASE_URL).origin,
          isDefault
        }))
    )
  }
  const { id, routeRevision } = JSON.parse(arg)
  if (id !== null && !Number.isSafeInteger(routeRevision)) {
    throw new Error('Claude route confirmation missing')
  }
  await profiles.commitEdit({ op: 'default', id, routeRevision }, checkController)
  return null
}

export async function applyDesktopClaudeChange(arg: string, revalidate: () => void) {
  const command = desktopClaudeCommand(arg)
  let closing: Promise<void> | undefined
  try {
    await desktopClaudeProfiles().commitEdit(command, revalidate, (id) => {
      // Queue the close before unlocking; wait for it only after releasing the catalog lock.
      closing = getStructuredAgentSessionHost()?.close(id, 'user-close')
      void closing?.catch(() => {})
    })
  } finally {
    await closing
  }
  return { ok: true }
}
