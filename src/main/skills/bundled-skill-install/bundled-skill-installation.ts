import {
  bundledSkillAvailable,
  isSelfHostedBuild
} from '../../../shared/self-hosted/feature-policy'
import type {
  BundledSkillInstallResult,
  BundledSkillPlan
} from '../../../shared/skills/bundled/bundled-skill-plan'
import { BUNDLED_SKILL_SOURCES, type BundledSkillSource } from './bundled-skill-sources'
import {
  autoUpdateBundledSkills,
  executeBundledSkillPlan,
  type BundledSkillExecuteInput
} from './bundled-skill-plan-execution'
import { nativeBundledSkillFilesystem } from './bundled-skill-filesystem'
import { buildBundledSkillPlan } from './bundled-skill-plan'

export type BundledSkillServiceInput = Omit<BundledSkillExecuteInput, 'filesystem' | 'sources'> &
  Partial<Pick<BundledSkillExecuteInput, 'filesystem' | 'sources'>>

const SELF_HOSTED_ORCA_CLI_DESCRIPTION = `description: >-
  Operate Mygorca-managed worktrees, folder contexts, terminals, repos, automations, and worktree
  comments through the \`mygorca\` CLI. Use when the user says "$orca-cli", "worktree",
  "child worktree", "spawn codex/claude in a worktree", "read/wait/send terminal",
  "handoff" / "handover" / "give this to another agent", or "ask/tell/message another agent"
  (including an agent on a paired server). Prefer it over raw git worktree or ad hoc PTYs when
  Mygorca state is involved. Built-in browser and Computer Use are disabled in self-hosted builds.`

function adaptSelfHostedBundledSkill(source: BundledSkillSource): BundledSkillSource {
  if (!isSelfHostedBuild() || source.name !== 'orca-cli') {
    return source
  }
  const text = source.text.replace(
    /^description: >-\n(?:  .*\n)+/m,
    `${SELF_HOSTED_ORCA_CLI_DESCRIPTION}\n`
  )
  return text === source.text ? source : { ...source, text }
}

function withDefaults(input: BundledSkillServiceInput): BundledSkillExecuteInput {
  return {
    destination: input.destination,
    agents: input.agents,
    providerRootOverrides: input.providerRootOverrides,
    names: input.names,
    force: input.force,
    installedOnly: input.installedOnly,
    stateDirectory: input.stateDirectory,
    lockTimeoutMs: input.lockTimeoutMs,
    filesystem: input.filesystem ?? nativeBundledSkillFilesystem,
    sources: (input.sources ?? BUNDLED_SKILL_SOURCES)
      .filter(bundledSkillAvailable)
      .map(adaptSelfHostedBundledSkill)
  }
}

export async function previewBundledSkillInstall(
  input: BundledSkillServiceInput
): Promise<BundledSkillPlan> {
  return (await buildBundledSkillPlan(withDefaults(input))).plan
}

/** Execute by preview digest, never by client-supplied operations. */
export async function installBundledSkills(
  input: BundledSkillServiceInput,
  planDigest: string
): Promise<BundledSkillInstallResult> {
  return executeBundledSkillPlan(withDefaults(input), planDigest)
}

/** Silent path: updates only hash-verified Orca copies of `names`, planned under the same locks. */
export async function autoUpdateInstalledBundledSkills(
  input: BundledSkillServiceInput & { names: readonly string[]; recordOnly?: boolean }
): Promise<BundledSkillInstallResult> {
  return autoUpdateBundledSkills({
    destination: input.destination,
    agents: input.agents,
    providerRootOverrides: input.providerRootOverrides,
    names: input.names,
    force: input.force,
    installedOnly: input.installedOnly,
    stateDirectory: input.stateDirectory,
    lockTimeoutMs: input.lockTimeoutMs,
    filesystem: input.filesystem ?? nativeBundledSkillFilesystem,
    sources: input.sources ?? BUNDLED_SKILL_SOURCES,
    recordOnly: input.recordOnly
  })
}
