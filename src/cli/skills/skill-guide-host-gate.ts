import { RuntimeClientError } from '../runtime/connection/types'
import type { HandlerContext } from '../dispatch/dispatch'

// Guides wrap feature-specific text in these blocks so agents only learn features the host has on.
export const GUIDE_HOST_CAPABILITIES = ['artifact-publishing', 'skill-publishing'] as const
export type GuideHostCapability = (typeof GUIDE_HOST_CAPABILITIES)[number]

const HOST_CAPABILITY_BLOCK =
  /<!-- host-capability: ([a-z-]+) -->\n+([\s\S]*?)\n+<!-- \/host-capability -->(\n*)/g

export function hasHostCapabilityBlocks(markdown: string): boolean {
  return markdown.includes('<!-- host-capability: ')
}

export function filterHostCapabilityBlocks(markdown: string, enabled: ReadonlySet<string>): string {
  return markdown.replace(HOST_CAPABILITY_BLOCK, (_block, name: string, body: string, tail) =>
    enabled.has(name) ? `${body}${tail}` : ''
  )
}

// Match either the marker or its payload so a misspelling cannot expose publishing help.
const CAPABILITY_HINT = /host[\s_-]*capabilit|(?:artifact|skill)[\s_-]*publishing|<!--\s*\//i

// Both publishing capabilities are disabled. Reject drift before it can hide unrelated guidance.
export function filterSelfHostedGuide(markdown: string): string {
  const source = markdown
    .replaceAll('\r\n', '\n')
    .replace(
      /\n4\. Check the listing status at `https:\/\/www\.onorca\.dev\/plugins\/<owner>\/<repo>`\./g,
      ''
    )
  if (!CAPABILITY_HINT.test(source)) {
    return source
  }
  const visible: string[] = []
  let hidden = false
  for (const line of source.split('\n')) {
    if (!CAPABILITY_HINT.test(line)) {
      if (!hidden) {
        visible.push(line)
      }
    } else if (
      !hidden &&
      GUIDE_HOST_CAPABILITIES.some((name) => line === `<!-- host-capability: ${name} -->`)
    ) {
      hidden = true
    } else if (hidden && line === '<!-- /host-capability -->') {
      hidden = false
    } else {
      throw new RuntimeClientError('invalid_guide', 'Unexpected host capability marker.')
    }
  }
  if (hidden) {
    throw new RuntimeClientError('invalid_guide', 'Unexpected end of host capability block.')
  }
  return visible.join('\n')
}

type SharingSettings = {
  artifactSharingEnabled?: boolean
  artifactSharingBlockedByTeam?: boolean
  agentSkillSharingEnabled?: boolean
}

/** Mirrors the publish commands' targets; any unreadable state hides the blocks (fail closed). */
export async function readEnabledHostCapabilities(
  ctx: HandlerContext
): Promise<ReadonlySet<GuideHostCapability>> {
  const enabled = new Set<GuideHostCapability>()
  try {
    const response = await ctx.client.call<{ settings?: SharingSettings }>(
      'settings.get',
      undefined,
      { timeoutMs: 2_000 }
    )
    const settings = response.result?.settings
    if (
      settings?.artifactSharingEnabled === true &&
      settings.artifactSharingBlockedByTeam !== true
    ) {
      enabled.add('artifact-publishing')
    }
    // `skills share` refuses forwarded and remote invocations, so their hosts cannot publish skills.
    if (
      settings?.agentSkillSharingEnabled === true &&
      !process.env.ORCA_CLI_CWD &&
      !ctx.client.isRemote
    ) {
      enabled.add('skill-publishing')
    }
  } catch {
    // Orca not running, sandboxed, or an older host; the publish commands still enforce the real gate.
  }
  return enabled
}
