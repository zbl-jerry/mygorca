import { getRuntimeEnvironmentRegistration } from '../../rpc/environment-revisions/runtime-environment-revision'
import { observedRuntimeEnvironmentRuntimeId } from '../../rpc/compatibility/runtime-compatibility-cache'
import {
  captureWebSessionIntentOwner,
  type captureRuntimeEnvironmentCall
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { toHostSessionTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { CreateWebRuntimeSessionTerminalArgs } from './terminal-create-contracts'

export type CreateTerminalShellParams = { command?: string; shell?: string }

export async function resolveCreateTerminalShellParams(
  environmentId: string,
  args: { command?: string; shell?: string }
): Promise<CreateTerminalShellParams> {
  if (!args.shell) {
    return { command: args.command }
  }
  if (
    await runtimeEnvironmentSupportsCapability(
      environmentId,
      SESSION_TABS_CREATE_TERMINAL_SHELL_RUNTIME_CAPABILITY
    )
  ) {
    return { command: args.command, shell: args.shell }
  }
  // Old hosts drop shell; typing the pick still starts it inside their default shell.
  return { command: args.command ?? args.shell }
}

async function buildPlainCreateTerminalParams(
  environmentId: string,
  args: CreateWebRuntimeSessionTerminalArgs
): Promise<Record<string, unknown>> {
  return {
    ...(args.claudeProfile
      ? { claudeProfile: { id: args.claudeProfile.id, revision: args.claudeProfile.revision } }
      : {}),
    worktree: toRuntimeWorktreeSelector(args.worktreeId),
    afterTabId: args.afterTabId ? toHostSessionTabId(args.afterTabId) : undefined,
    targetGroupId: args.targetGroupId,
    ...(await resolveCreateTerminalShellParams(environmentId, args)),
    cwd: args.cwd,
    ...(args.env ? { env: args.env } : {}),
    ...(args.envToDelete ? { envToDelete: args.envToDelete } : {}),
    startupCommandDelivery: args.startupCommandDelivery,
    ...(args.launchConfig ? { launchConfig: args.launchConfig } : {}),
    ...(args.launchToken ? { launchToken: args.launchToken } : {}),
    ...(args.viewMode ? { viewMode: args.viewMode } : {}),
    // Old hosts use activate:false; new hosts use select/navigation for caller-local focus.
    activate: false,
    select: args.activate !== false,
    navigation: 'caller'
  }
}

export const staleProfile = 'Claude profile is no longer available. Reopen the menu and try again.'

export function terminalCreateOwner(
  environmentId: string,
  args: CreateWebRuntimeSessionTerminalArgs
) {
  const profile = args.claudeProfile
  if (!profile) {
    return captureWebSessionIntentOwner(environmentId)
  }
  if (
    args.agent ||
    args.launchAgent ||
    profile.environmentId !== environmentId ||
    !profile.registration ||
    profile.registration !== getRuntimeEnvironmentRegistration(environmentId) ||
    !profile.runtimeId?.trim() ||
    profile.runtimeId !== observedRuntimeEnvironmentRuntimeId(environmentId)
  ) {
    return null
  }
  return { environmentId, pairingRevision: profile.registration.revision }
}

export async function createPlainTerminal(
  environmentId: string,
  args: CreateWebRuntimeSessionTerminalArgs,
  callEnvironment: ReturnType<typeof captureRuntimeEnvironmentCall>
) {
  const params = await buildPlainCreateTerminalParams(environmentId, args)
  if (args.claudeProfile && !terminalCreateOwner(environmentId, args)) {
    throw new Error(staleProfile)
  }
  return callEnvironment({
    method: 'session.tabs.createTerminal',
    params,
    ...(args.claudeProfile ? { expectedEnvironmentRuntimeId: args.claudeProfile.runtimeId } : {}),
    timeoutMs: 15_000
  })
}
