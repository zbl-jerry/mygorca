import { isSelfHostedBuild } from '../../shared/self-hosted/feature-policy'
import { resolveCompatibilityCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { BOT_NOTED_GUIDES, botGuideNote } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choice-values'
import { readCallerBot } from '../bots/caller-bot'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { writeStdoutLine } from '../output/stdout-line'
import {
  loadCanonicalGuides,
  requireTopic,
  type BundledSkillGuide,
  type BundledSkillGuideReference
} from './bundled-skill-guide-table'
import {
  filterHostCapabilityBlocks,
  filterSelfHostedGuide,
  hasHostCapabilityBlocks,
  readEnabledHostCapabilities
} from './skill-guide-host-gate'

type GuideSelection = { full: boolean; reference: string | null; listReferences: boolean }
type HostGate = (markdown: string) => Promise<string>

// Query the host at most once, and only when the served text has host-gated blocks.
function createHostGate(ctx: HandlerContext): HostGate {
  const command = isSelfHostedBuild() ? resolveCompatibilityCliCommand() : null
  let enabled: ReturnType<typeof readEnabledHostCapabilities> | undefined
  return async (markdown) => {
    if (!command) {
      return hasHostCapabilityBlocks(markdown)
        ? filterHostCapabilityBlocks(markdown, await (enabled ??= readEnabledHostCapabilities(ctx)))
        : markdown
    }
    const gated = filterSelfHostedGuide(markdown)
    if (
      /\b(?:built-in browser|(?:orca-)?(?:browser-use|computer-use)|agent-browser|(?:orca|mygorca) (?:computer|browser|bot tools|tab profile))\b|--browser-profile\b/i.test(
        gated
      )
    ) {
      throw new RuntimeClientError('invalid_guide', 'Unexpected disabled tool in skill guide.')
    }
    // Replace only command words, never ORCA_* variables or topic names.
    return gated.replace(
      /(^|[\s`(])(?:ORCA|orca)(?=[ \t])/gm,
      (_, prefix: string) => `${prefix}${command}`
    )
  }
}

// Accept references/<file>.md exactly as published in the kernel's gate table.
function normalizeReferenceSelector(value: string): string {
  return value
    .trim()
    .replace(/^references\//, '')
    .replace(/\.md$/, '')
}

function resolveSelection(flags: Map<string, string | boolean>): GuideSelection {
  const full = flags.has('full')
  const listReferences = flags.get('references') === true
  const requested = flags.get('reference')
  const hasReference = flags.has('reference')
  if (listReferences && full) {
    throw new RuntimeClientError('invalid_argument', 'Use either --references or --full, not both.')
  }
  if (listReferences && hasReference) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --references or --reference, not both.'
    )
  }
  if (full && hasReference) {
    throw new RuntimeClientError('invalid_argument', 'Use either --full or --reference, not both.')
  }
  if (hasReference && (typeof requested !== 'string' || requested.trim().length === 0)) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --reference')
  }
  return {
    full,
    reference: typeof requested === 'string' ? requested : null,
    listReferences
  }
}

function requireReferences(guide: BundledSkillGuide): readonly BundledSkillGuideReference[] {
  if (guide.references.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Guide "${guide.name}" has no bundled references.`
    )
  }
  return guide.references
}

// A reference whose blocks are all withheld is not served at all.
async function servedReferences(
  guide: BundledSkillGuide,
  gate: HostGate
): Promise<BundledSkillGuideReference[]> {
  const references = await Promise.all(
    requireReferences(guide).map(async ({ name, markdown }) => ({
      name,
      markdown: await gate(markdown)
    }))
  )
  return references.filter((reference) => reference.markdown.trim().length > 0)
}

async function requireReference(
  guide: BundledSkillGuide,
  requested: string,
  gate: HostGate
): Promise<BundledSkillGuideReference> {
  const selector = normalizeReferenceSelector(requested)
  const match = requireReferences(guide).find((reference) => reference.name === selector)
  if (!match) {
    const available = (await servedReferences(guide, gate))
      .map((reference) => reference.name)
      .join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `Unknown reference "${requested}" for ${guide.name}. Available: ${available}`
    )
  }
  const markdown = await gate(match.markdown)
  if (markdown.trim().length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Reference "${requested}" for ${guide.name} is unavailable: the Orca feature it covers is turned off on this host.`
    )
  }
  return { name: match.name, markdown }
}

// Composed at serve time so withheld references leave no trace in --full.
function composeFullGuide(
  markdown: string,
  references: readonly BundledSkillGuideReference[]
): string {
  if (references.length === 0) {
    return markdown
  }
  const header =
    '\n\n---\n\n# Bundled references\n\n' +
    'These references belong to the version-matched guide above. Read only the documents ' +
    'named by its action gates.\n'
  const documents = references
    .map(
      (reference) =>
        `\n<!-- bundled-reference: references/${reference.name}.md -->\n\n${reference.markdown.trimEnd()}\n`
    )
    .join('')
  return `${markdown.trimEnd()}${header}${documents}`
}

/** The guide after a line on how the asking bot's owner wants it to work, where that changes it. */
async function withBotNote(
  ctx: HandlerContext,
  gate: HostGate,
  topics: readonly string[],
  markdown: string
): Promise<string> {
  const noted = topics.some((topic) => BOT_NOTED_GUIDES.has(topic))
  const choices = noted ? (await readCallerBot(ctx.client))?.choices : undefined
  const note = botGuideNote(choices ?? BOT_WORK_CHOICE_DEFAULTS, topics)
  if (!note) {
    return markdown
  }
  const [frontmatter = ''] = FRONTMATTER.exec(markdown) ?? []
  return `${frontmatter}${await gate(note)}\n\n${markdown.slice(frontmatter.length)}`
}

const FRONTMATTER = /^---\n[\s\S]*?\n---\n+/

// The installed skill file already showed the agent this block, so the compact print leaves it out.
function withoutFrontmatter(markdown: string): string {
  return markdown.replace(FRONTMATTER, '')
}

export const SKILL_GUIDE_GET_HANDLER: Record<string, CommandHandler> = {
  'skills get': async (ctx) => {
    const { flags, json } = ctx
    const selection = resolveSelection(flags)
    const guides = await loadCanonicalGuides()
    const guide = requireTopic(flags, guides)
    const gate = createHostGate(ctx)

    if (selection.listReferences) {
      const names = (await servedReferences(guide, gate)).map((reference) => reference.name)
      writeStdoutLine(
        json ? JSON.stringify({ name: guide.name, references: names }, null, 2) : names.join('\n')
      )
      return
    }

    if (selection.reference !== null) {
      const found = await requireReference(guide, selection.reference, gate)
      const topics = [guide.name, `${guide.name}/${found.name}`]
      const reference = { ...found, markdown: await withBotNote(ctx, gate, topics, found.markdown) }
      writeStdoutLine(
        json
          ? JSON.stringify(
              { name: guide.name, reference: reference.name, markdown: reference.markdown },
              null,
              2
            )
          : reference.markdown
      )
      return
    }

    const kernel = await gate(guide.markdown)
    const withReferences = selection.full && guide.references.length > 0
    const topics = [
      guide.name,
      ...(withReferences ? guide.references.map(({ name }) => `${guide.name}/${name}`) : [])
    ]
    const markdown = await withBotNote(
      ctx,
      gate,
      topics,
      withReferences ? composeFullGuide(kernel, await servedReferences(guide, gate)) : kernel
    )
    writeStdoutLine(
      json
        ? JSON.stringify({ name: guide.name, full: selection.full, markdown }, null, 2)
        : selection.full
          ? markdown
          : withoutFrontmatter(markdown)
    )
  }
}
