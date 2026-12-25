import { homedir } from 'node:os'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { assertTuiAgentLaunchEnabled } from '../../agent-launch/disabled-agent-launch-refusal'
import { deliverTerminalAgentLaunchPrompt } from '../../runtime/rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { guardClaudeProfile } from './automation-claude-profile'
import { automationTerminalLaunchInputs } from '../../../shared/automations/launch/automation-launch-setup'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
// Automations observe PTYs, so launch terminal agents regardless of the chat default.

import type { AgentLaunchSurfaceExecution } from '../../agent-launch/agent-launch-execution'
import { openAgentLaunch } from '../../agent-launch/agent-launch-executor'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { RuntimeTerminalCreate } from '../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AutomationRunLaunchError, type AutomationLaunch } from './automation-launch'
import { requireWorkspaceId, resolveLocalExistingWorkspace } from './automation-existing-workspace'
import { sendToReusableSession } from './automation-terminal-reuse'
import { buildAutomationWorktreeCreateArgs } from './automation-workspace-create'
import type { AutomationLaunchGate } from './automation-launch-gate'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'

const TERMINAL_ONLY_MESSAGE = 'An automation starts a terminal agent only.'

type LaunchedTerminal = {
  handle: string
  tabId?: string | null
  paneKey?: string | null
  ptyId?: string | null
}

export type AutomationTerminalAgentLaunch = Omit<AutomationLaunch, 'completion'> & {
  terminalHandle: string
}

export async function launchAutomationTerminalAgent(
  runtime: OrcaRuntimeService,
  request: {
    automation: Automation
    run: Pick<AutomationRun, 'id' | 'title' | 'scheduledFor' | 'trigger'>
    target: AutomationRepoRunTarget
    runs: readonly AutomationRun[]
    gate: AutomationLaunchGate
  }
): Promise<AutomationTerminalAgentLaunch> {
  const { automation, run, target, gate } = request
  const agent = automation.agentId
  const profiles = guardClaudeProfile(automation, gate)
  const route = profiles?.automationRoute(automation.id)
  const selectedTarget =
    automation.workspaceMode === 'existing'
      ? await resolveLocalExistingWorkspace(runtime, automation, target)
      : undefined
  const selectedWorkspace = selectedTarget?.managedWorktree
  if (route) {
    const inputs = automationTerminalLaunchInputs(automation)
    if (
      !selectedWorkspace ||
      (selectedTarget?.scope.folderWorkspace?.executionHostId ??
        selectedWorkspace.hostId ??
        getRepoExecutionHostId(target.repo)) !== LOCAL_EXECUTION_HOST_ID ||
      getRepoExecutionHostId(target.repo) !== LOCAL_EXECUTION_HOST_ID ||
      process.platform === 'win32' ||
      !isBunCompiledExecutable() ||
      inputs.agentArgs ||
      inputs.extraAgentArgs ||
      Object.keys(inputs.sessionOptions ?? {}).length
    ) {
      throw new AutomationRunLaunchError(
        'Managed Claude terminals require an existing local workspace on packaged macOS or Linux and no custom arguments.'
      )
    }
    assertTuiAgentLaunchEnabled(agent, runtime.requireStore().getSettings().disabledTuiAgents)
  }
  // The startup plan trims the prompt for every agent; a blank one launches the agent bare.
  const text = automation.prompt?.trim()
  if (automation.reuseSession && automation.workspaceMode === 'existing' && text) {
    const reused = await sendToReusableSession(
      runtime,
      { ...request, text, route },
      selectedWorkspace?.displayName ?? null,
      selectedWorkspace?.hostId ?? getRepoExecutionHostId(target.repo)
    )
    if (reused) {
      return reused
    }
  }
  if (route && profiles && selectedWorkspace) {
    await profiles.bindTerminalRun(automation.id, run.id, route)
    gate.check()
    const argv = [
      '/usr/bin/env',
      'ORCA_SELF_HOSTED=1',
      `ORCA_USER_DATA=${getProfileUserDataPath()}`,
      `HOME=${homedir()}`,
      process.execPath,
      '--claude-profile-run',
      '--automation',
      automation.id,
      run.id
    ]
    if (argv.some((value) => /[\r\n\0]/.test(value))) {
      throw new AutomationRunLaunchError('Invalid managed Claude terminal launch.')
    }
    const terminal = await runtime.createTerminal(
      `id:${selectedWorkspace.id}`,
      {
        command: `exec ${argv.map(quotePosixShell).join(' ')}`,
        launchAgent: 'claude',
        title: run.title,
        surfaceOwner: false,
        signal: gate.signal
      },
      undefined,
      selectedWorkspace,
      selectedTarget?.scope.folderWorkspace ?? undefined
    )
    return {
      ...runTargetOf(terminal, selectedWorkspace.id, selectedWorkspace.displayName ?? null),
      ...(text
        ? {
            delivery: deliverTerminalAgentLaunchPrompt({
              runtime,
              handle: terminal.handle,
              agent: 'claude',
              freshLaunch: true,
              terminalCreation: terminal,
              signal: gate.signal,
              text,
              assertBeforePromptWrite: () => {
                gate.check()
                profiles.checkTerminalRun(automation.id, run.id)
              }
            }).then(
              (sent) => ({ error: sent ? null : 'Claude terminal prompt was not delivered.' }),
              () => ({ error: 'Check the Claude terminal and profile before retrying.' })
            )
          }
        : {})
    }
  }
  const execution: AgentLaunchSurfaceExecution = {
    runtime,
    signal: gate.signal,
    intent: {
      agent,
      // The workspace factory supplies create arguments from the automation.
      target:
        automation.workspaceMode === 'new_per_run'
          ? { kind: 'create-worktree', create: {} }
          : { kind: 'existing', worktree: requireWorkspaceId(automation) },
      ...(text ? { prompt: { text, delivery: 'submit' as const } } : {})
    },
    terminalOnly: true,
    workspaces: {
      createWorktree: async ({ startupAgent, startupPrompt }) => {
        gate.check()
        if (startupAgent === undefined) {
          throw new Error(TERMINAL_ONLY_MESSAGE)
        }
        const { startupPrompt: _prompt, ...create } = buildAutomationWorktreeCreateArgs({
          automation,
          run,
          repo: target.repo
        })
        let startupTerminalCreation: RuntimeTerminalCreate | undefined
        let promptRodeLaunchCommand = false
        const created = await runtime.createManagedWorktree({
          onStartupTerminalCreated: (terminal) => {
            startupTerminalCreation = terminal
          },
          ...create,
          signal: gate.signal,
          startupAgent,
          ...(startupPrompt
            ? {
                startupPrompt,
                startupPromptCarry: 'force-line' as const,
                onStartupPromptCarry: (carried: boolean) => {
                  promptRodeLaunchCommand = carried
                }
              }
            : {})
        })
        const startup = created.startupTerminal
        if (!startup?.handle) {
          const message =
            created.warning || 'Automation workspace was created, but no agent terminal started.'
          // A terminal that started before a later startup step failed still belongs to the run.
          throw startupTerminalCreation
            ? new AutomationRunLaunchError(
                message,
                runTargetOf(
                  startupTerminalCreation,
                  created.worktree.id,
                  created.worktree.displayName ?? null
                )
              )
            : new Error(message)
        }
        return {
          worktreeId: created.worktree.id,
          startupTerminalHandle: startup.handle,
          startupTerminalCreation,
          ...(startup.paneKey ? { startupTerminalPaneKey: startup.paneKey } : {}),
          // force-line keeps long prompts on the launch command; one it cannot carry is pasted after start.
          ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {})
        }
      }
    },
    surfaces: {
      createStructuredSession: () => {
        throw new Error(TERMINAL_ONLY_MESSAGE)
      },
      createTerminalAgent: async ({ worktreeId, startupPrompt }) => {
        gate.check()
        const resolved = selectedWorkspace
        if (!resolved) {
          throw new Error('The target workspace is no longer available.')
        }
        let promptRodeLaunchCommand = false
        const launched = await runtime.launchAgentTerminal(
          `id:${worktreeId}`,
          {
            agent,
            prompt: startupPrompt ?? '',
            title: run.title,
            suppressStartupUpdatePrompt: true,
            ...automationTerminalLaunchInputs(automation),
            // Run now is the user's act and may start a stopped WSL distro; a scheduled run never does.
            ...(run.trigger === 'scheduled' ? {} : { wslUserAct: true as const }),
            surfaceOwner: false,
            signal: gate.signal,
            onStartupPromptCarry: (carried) => {
              promptRodeLaunchCommand = carried
            }
          },
          {
            worktree: resolved,
            repo: target.repo,
            folderWorkspace: selectedTarget?.scope.folderWorkspace ?? undefined
          }
        )
        return {
          handle: launched.handle,
          terminalCreation: launched,
          ...(launched.paneKey ? { paneKey: launched.paneKey } : {}),
          // An uncarried prompt is pasted by deliverTerminalPrompt, whose result the run records.
          ...(promptRodeLaunchCommand ? { promptRodeLaunchCommand } : {})
        }
      },
      deliverTerminalPrompt: ({ handle, prompt, terminalCreation }) => {
        gate.check()
        return runtime.deliverStartupFollowup(
          handle,
          { agent, prompt: prompt.text },
          { terminalCreation, signal: gate.signal }
        )
      }
    }
  }
  const opened = await openAgentLaunch(execution)
  const { outcome, worktreeId } = opened.surface
  if (outcome.kind !== 'terminal') {
    throw new Error(TERMINAL_ONLY_MESSAGE)
  }
  return {
    ...runTargetOf(
      { paneKey: outcome.paneKey, ...opened.terminalCreation, handle: outcome.handle },
      worktreeId,
      selectedWorkspace?.displayName ?? null
    ),
    delivery: opened.settlement.then((settled) => ({
      error:
        settled.status === 'rejected'
          ? settled.reason instanceof Error
            ? settled.reason.message
            : String(settled.reason)
          : settled.value.prompt?.outcome === 'not-delivered'
            ? `${tuiAgentDisplayName(agent)} started, but Orca could not send this run's prompt.`
            : null
    }))
  }
}

/** A null display name lets the run store resolve it from the workspace's metadata. */
function runTargetOf(
  terminal: LaunchedTerminal,
  workspaceId: string,
  workspaceDisplayName: string | null
): AutomationTerminalAgentLaunch {
  return {
    workspaceId,
    workspaceDisplayName,
    terminalHandle: terminal.handle,
    terminalSessionId: terminal.tabId ?? null,
    terminalPaneKey: terminal.paneKey ?? null,
    terminalPtyId: terminal.ptyId ?? null
  }
}

export type RunOwnHandleRuntime = Pick<
  OrcaRuntimeService,
  'getTerminalHandleForPaneKey' | 'getTerminalPtyIdForHandle' | 'getPtyLivenessVerdict'
>

/** Reject reused pane handles whose PTY no longer belongs to this run, or has exited. */
import { runOwnHandle } from '../terminal-retention/runtime-run-terminal-retention'
export { runOwnHandle }
