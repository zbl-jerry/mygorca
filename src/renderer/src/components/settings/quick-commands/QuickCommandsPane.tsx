import { useCallback, useEffect, useMemo, useState } from 'react'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../shared/repository/repo-host-identity'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { getTerminalQuickCommandScope } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { createTerminalQuickCommandDraft } from '@/components/terminal-quick-commands/terminal-quick-command-dialog-draft'
import { TerminalQuickCommandDialog } from '@/components/terminal-quick-commands/TerminalQuickCommandDialog'
import { searchTerminalQuickCommands } from '#shared/terminal/quick-commands/terminal-quick-command-search'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getMygoLocalEnvironmentId } from '@/runtime/hosts/mygo-local-host'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { getSettingOwnershipSummary } from '../page/setting-ownership'
import { useTranslate } from '@/i18n/use-translate'
import { QuickCommandsList, QuickCommandsServerState } from './QuickCommandsList'
import { QuickCommandsToolbar } from './QuickCommandsToolbar'
import { QUICK_COMMANDS_SETTINGS_TARGET_ID } from './quick-commands-search'
import { GLOBAL_SCOPE_KEY } from './QuickCommandsScopeFilter'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getTerminalQuickCommandHostOptions,
  shouldShowTerminalQuickCommandHostOwnership
} from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { appStoreActions } from '@/store/actions'
import { getQuickCommandScopeRepos } from '@/lib/terminal/quick-commands/quick-command-scope-repos'

type QuickCommandsPaneProps = {
  settings: GlobalSettings
  addCommandIntentSignal?: number
}

type EditorState = {
  mode: 'add' | 'edit'
  command: TerminalQuickCommand
  pairingRevision: number | undefined
  hostId: ExecutionHostId
} | null

export function shouldOpenQuickCommandAddIntent(
  addCommandIntentSignal: number | undefined,
  consumedAddIntentSignal: number
): boolean {
  return Boolean(addCommandIntentSignal && consumedAddIntentSignal !== addCommandIntentSignal)
}

function getAvailableQuickCommandHostId(
  selectedHostId: ExecutionHostId,
  hostOptions: readonly { id: ExecutionHostId }[]
): ExecutionHostId {
  return hostOptions.some((host) => host.id === selectedHostId)
    ? selectedHostId
    : LOCAL_EXECUTION_HOST_ID
}

function getQuickCommandHostPairingRevision(
  hostId: ExecutionHostId,
  runtimeEnvironments: readonly { id: string; createdAt: number; pairingRevision?: number }[]
): number | undefined {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime'
    ? listedRuntimeEnvironmentRevision(
        runtimeEnvironments.find((environment) => environment.id === host.environmentId),
        host.environmentId
      )
    : undefined
}

export function QuickCommandsPane({
  settings,
  addCommandIntentSignal
}: QuickCommandsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const repos = useUserManagedRepos()
  const activeRepoId = useAppStoreKey('activeRepoId')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const runtimeCommands = useAppStoreKey('runtimeTerminalQuickCommands')
  const loadRuntimeCommands = appStoreActions.loadRuntimeTerminalQuickCommands
  const ownership = getSettingOwnershipSummary('terminalQuickCommands', t)
  const confirm = useConfirmationDialog()
  const [selectedHostId, setSelectedHostId] = useState<ExecutionHostId>(LOCAL_EXECUTION_HOST_ID)
  const localEnvironmentId = getMygoLocalEnvironmentId(runtimeEnvironments)
  const localServerId = localEnvironmentId ? toRuntimeExecutionHostId(localEnvironmentId) : null
  const storageHosts = getTerminalQuickCommandHostOptions(settings, runtimeEnvironments)
  const hostOptions = storageHosts.filter((host) => host.id !== localServerId)
  const isLocal = selectedHostId === LOCAL_EXECUTION_HOST_ID
  const serverHostId = isLocal && localServerId ? localServerId : selectedHostId
  const serverHost = parseExecutionHostId(serverHostId)
  const selectedEnvironmentId = serverHost?.kind === 'runtime' ? serverHost.environmentId : null
  const showLocalCommands = isLocal || !selectedEnvironmentId
  const selectedRuntimeConnectionGeneration = selectedEnvironmentId
    ? (runtimeStatuses.get(selectedEnvironmentId)?.connectionGeneration ?? 0)
    : 0
  const selectedRuntimeCommands = selectedEnvironmentId
    ? runtimeCommands.get(selectedEnvironmentId)
    : undefined
  const selectedRuntimeCommandsAreCurrent =
    selectedRuntimeCommands?.connectionGeneration === selectedRuntimeConnectionGeneration
  const localCommands = showLocalCommands ? (settings.terminalQuickCommands ?? []) : []
  const serverCommands = selectedRuntimeCommandsAreCurrent
    ? (selectedRuntimeCommands?.commands ?? [])
    : []
  const canManageSelectedHost =
    showLocalCommands ||
    (selectedRuntimeCommandsAreCurrent && selectedRuntimeCommands?.supported === true)

  useEffect(() => {
    if (selectedEnvironmentId) {
      void loadRuntimeCommands(selectedEnvironmentId, { force: true })
    }
  }, [loadRuntimeCommands, selectedEnvironmentId, selectedRuntimeConnectionGeneration])

  const [editor, setEditor] = useState<EditorState>(null)
  const [consumedAddIntentSignal, setConsumedAddIntentSignal] = useState(0)
  // Null means sticky All so newly added repos appear automatically, matching Tasks filtering.
  const [scopeSelection, setScopeSelection] = useState<ReadonlySet<string> | null>(null)
  const [scopePopoverOpen, setScopePopoverOpen] = useState(false)
  const [query, setQuery] = useState('')

  const availableHostId = getAvailableQuickCommandHostId(selectedHostId, hostOptions)
  const editorHosts = editor?.mode === 'edit' ? storageHosts : hostOptions
  // Why not the connection: a server restart keeps its pairing, and closing the editor drops the draft.
  const editorHostIsCurrent =
    editor === null ||
    (editorHosts.some((option) => option.id === editor.hostId) &&
      getQuickCommandHostPairingRevision(editor.hostId, runtimeEnvironments) ===
        editor.pairingRevision)
  if (availableHostId !== selectedHostId) {
    setSelectedHostId(availableHostId)
    setScopeSelection(null)
  }
  if (!editorHostIsCurrent) {
    setEditor(null)
  }

  const serverRepos = selectedEnvironmentId
    ? repos.filter((repo) => getRepoExecutionHostId(repo) === serverHostId)
    : repos
  const hostRepos = showLocalCommands
    ? getQuickCommandScopeRepos(repos, selectedHostId)
    : serverRepos
  const repoById = useMemo(() => new Map(hostRepos.map((repo) => [repo.id, repo])), [hostRepos])

  const serverRepoById = useMemo(
    () => new Map(serverRepos.map((repo) => [repo.id, repo])),
    [serverRepos]
  )
  const allScopeKeys = useMemo(
    () => new Set<string>([GLOBAL_SCOPE_KEY, ...hostRepos.map(getRepoHostIdentity)]),
    [hostRepos]
  )
  const effectiveSelection: ReadonlySet<string> = scopeSelection ?? allScopeKeys
  const showAll = scopeSelection === null

  const selectedRepoIds = useMemo(
    () =>
      new Set(
        hostRepos
          .filter((repo) => effectiveSelection.has(getRepoHostIdentity(repo)))
          .map((repo) => repo.id)
      ),
    [effectiveSelection, hostRepos]
  )
  const matchesScope = (command: TerminalQuickCommand, server: boolean): boolean => {
    if (showAll) {
      return true
    }
    const scope = getTerminalQuickCommandScope(command)
    if (scope.type === 'global') {
      return effectiveSelection.has(GLOBAL_SCOPE_KEY)
    }
    // Local commands are client-wide; server commands belong only to that host's registration.
    return server
      ? effectiveSelection.has(getRepoHostIdentityForParts(scope.repoId, serverHostId))
      : selectedRepoIds.has(scope.repoId)
  }
  const visibleLocal = searchTerminalQuickCommands(
    localCommands.filter((cmd) => matchesScope(cmd, false)),
    query
  )
  const visibleServer = searchTerminalQuickCommands(
    serverCommands.filter((cmd) => matchesScope(cmd, true)),
    query
  )

  const createDraftForCurrentFilter = useCallback((): TerminalQuickCommand => {
    // Create in a sole selected repo/global scope; otherwise prefer the active repo, then global.
    if (!showAll) {
      if (selectedRepoIds.size === 1 && !effectiveSelection.has(GLOBAL_SCOPE_KEY)) {
        return createTerminalQuickCommandDraft({ type: 'repo', repoId: [...selectedRepoIds][0] })
      }
      if (selectedRepoIds.size === 0 && effectiveSelection.has(GLOBAL_SCOPE_KEY)) {
        return createTerminalQuickCommandDraft({ type: 'global' })
      }
    }
    if (activeRepoId && repoById.has(activeRepoId)) {
      return createTerminalQuickCommandDraft({ type: 'repo', repoId: activeRepoId })
    }
    return createTerminalQuickCommandDraft({ type: 'global' })
  }, [activeRepoId, effectiveSelection, repoById, selectedRepoIds, showAll])

  const intentSignal = addCommandIntentSignal
  if (
    typeof intentSignal === 'number' &&
    shouldOpenQuickCommandAddIntent(intentSignal, consumedAddIntentSignal)
  ) {
    // Consume deep-link add intent before paint so the editor opens without a pane-only flash.
    setConsumedAddIntentSignal(intentSignal)
    setEditor({
      mode: 'add',
      command: createDraftForCurrentFilter(),
      pairingRevision: getQuickCommandHostPairingRevision(selectedHostId, runtimeEnvironments),
      hostId: selectedHostId
    })
  }

  const toggleScope = (key: string): void => {
    const current = new Set(effectiveSelection)
    if (current.has(key)) {
      // Keep at least one scope; an empty set would hide every command without explanation.
      if (current.size <= 1) {
        return
      }
      current.delete(key)
    } else {
      current.add(key)
    }
    setScopeSelection(current.size === allScopeKeys.size ? null : current)
  }

  const handleSelectAll = (): void => {
    if (showAll) {
      // Match Tasks: clicking active All collapses to Global instead of an empty set.
      setScopeSelection(new Set([GLOBAL_SCOPE_KEY]))
      return
    }
    setScopeSelection(null)
  }

  const saveCommand = async (next: TerminalQuickCommand): Promise<boolean> => {
    if (
      !editor ||
      !(
        editorHosts.some((option) => option.id === editor.hostId) &&
        getQuickCommandHostPairingRevision(editor.hostId, runtimeEnvironments) ===
          editor.pairingRevision
      )
    ) {
      setEditor(null)
      return false
    }
    appStoreActions.recordFeatureInteraction('quick-commands')
    return await appStoreActions.upsertTerminalQuickCommand(editor.hostId, next)
  }

  const removeCommand = async (
    hostId: ExecutionHostId,
    command: TerminalQuickCommand
  ): Promise<void> => {
    const confirmed = await confirm({
      title: t('common.delete', 'Delete'),
      description: [
        command.label || t('auto.components.settings.QuickCommandsPane.untitled', 'Untitled'),
        t(
          'auto.components.settings.QuickCommandsPane.3d9dc558e8',
          'This quick command will be removed from your saved list.'
        )
      ].join('\n'),
      confirmLabel: t('auto.components.settings.QuickCommandsPane.ec1ed99e70', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    if (
      hostId === serverHostId &&
      selectedEnvironmentId &&
      getRuntimeEnvironmentConnectionGeneration(selectedEnvironmentId) !==
        selectedRuntimeConnectionGeneration
    ) {
      return
    }
    void appStoreActions.deleteTerminalQuickCommand(hostId, command.id)
  }

  const openAddDialog = (): void =>
    setEditor({
      mode: 'add',
      command: createDraftForCurrentFilter(),
      pairingRevision: getQuickCommandHostPairingRevision(selectedHostId, runtimeEnvironments),
      hostId: selectedHostId
    })

  const renderList = (
    hostId: ExecutionHostId,
    visibleCommands: TerminalQuickCommand[]
  ): React.JSX.Element => (
    <QuickCommandsList
      key={hostId}
      hasCommands={localCommands.length > 0 || serverCommands.length > 0}
      visibleCommands={visibleCommands}
      hasQuery={query.trim().length > 0}
      repoById={hostId === localServerId ? serverRepoById : repoById}
      onEdit={(command) =>
        setEditor({
          mode: 'edit',
          command,
          pairingRevision: getQuickCommandHostPairingRevision(hostId, runtimeEnvironments),
          hostId
        })
      }
      onRemove={(command) => void removeCommand(hostId, command)}
    />
  )

  return (
    <div id={QUICK_COMMANDS_SETTINGS_TARGET_ID} className="space-y-4">
      {shouldShowTerminalQuickCommandHostOwnership(hostOptions) ? (
        <p className="text-xs text-muted-foreground">{ownership.description}</p>
      ) : null}

      <QuickCommandsToolbar
        query={query}
        setQuery={setQuery}
        hostOptions={hostOptions}
        showHostSelect={shouldShowTerminalQuickCommandHostOwnership(hostOptions)}
        selectedHostId={selectedHostId}
        onHostChange={(hostId) => {
          setSelectedHostId(hostId)
          setScopeSelection(null)
        }}
        canAdd={canManageSelectedHost}
        onAdd={openAddDialog}
        repos={hostRepos}
        effectiveSelection={effectiveSelection}
        showAll={showAll}
        scopePopoverOpen={scopePopoverOpen}
        setScopePopoverOpen={setScopePopoverOpen}
        handleSelectAll={handleSelectAll}
        toggleScope={toggleScope}
      />

      {visibleLocal.length > 0 && renderList(selectedHostId, visibleLocal)}
      <QuickCommandsServerState
        active={Boolean(selectedEnvironmentId)}
        state={selectedRuntimeCommandsAreCurrent ? selectedRuntimeCommands : undefined}
        onRetry={() => {
          if (selectedEnvironmentId) {
            void loadRuntimeCommands(selectedEnvironmentId, { force: true })
          }
        }}
      >
        {isLocal && visibleServer.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {storageHosts.find((host) => host.id === localServerId)?.label ?? localEnvironmentId}
          </p>
        ) : null}
        {visibleServer.length > 0 || visibleLocal.length === 0
          ? renderList(serverHostId, visibleServer)
          : null}
      </QuickCommandsServerState>

      {editor !== null ? (
        <TerminalQuickCommandDialog
          open
          mode={editor.mode}
          command={editor.command}
          hostId={editor.hostId}
          repos={editor.hostId === localServerId ? serverRepos : hostRepos}
          defaultAdvancedOpen
          agentPromptMaxLength={getTerminalQuickCommandHostPromptMaxLength(
            runtimeStatuses,
            editor.hostId
          )}
          onOpenChange={(open) => !open && setEditor(null)}
          onSave={saveCommand}
        />
      ) : null}
    </div>
  )
}
