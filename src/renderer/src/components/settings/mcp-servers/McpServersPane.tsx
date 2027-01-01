// Settings › MCP servers: the picked host's servers by where they come from. Yours (added in Orca),
// From plugins, and In your agents (set up inside an agent, with Move to Orca).
import React, { useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { selfHosted } from '@/lib/self-hosted'
import { basename } from '@/lib/path'
import { isMygoRelaySettingsTarget } from '@/runtime/hosts/selection/settings-host-scope'
import { RelaySettingsNotice } from '../host-scope/RelaySettingsNotice'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import type { BotToolInput } from '#shared/bot-tools'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { mcpMoveRemovesFrom, type DiscoveredMcpServer } from '#shared/mcp-servers/mcp-servers'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  addMcpServer,
  importMcpServer,
  readMcpServerDetails,
  type McpServerDetails,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup, SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { useMcpServers, useStableMcpTarget } from './use-mcp-servers'
import { useMcpServerAgents } from './mcp-server-agents'
import { useMcpHostWorkspaces } from './use-mcp-host-workspaces'
import { summarizeMcpWorkspaces } from './mcp-server-workspace-choice'
import {
  mcpAgentNames,
  mcpAgentsSummary,
  mcpServerKeyMissing,
  mcpServerLine,
  mcpServerNeedsSignIn,
  mcpServerStatus,
  mcpServerTitle,
  mcpWorkspacesSummaryText
} from './mcp-server-words'
import { McpAddServerRow, McpDiscoveredRow, McpServerListRow } from './McpServerRows'
import { McpServerSignInDialog, type McpSignInServer } from './McpServerSignInDialog'
import { McpServersAddDialog } from './McpServersAddDialog'
import { McpCopyProgressBanner, McpEmptyHost, type McpCopyProgress } from './McpEmptyHost'
import { showMcpServerChangeToast } from './mcp-server-change-toast'
import { useMountedRef } from '@/hooks/useMountedRef'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

/** The server as another host adds it: the same address or command, without its saved values. */
function withoutSecrets({ server }: McpServerDetails): BotToolInput {
  return 'url' in server
    ? { name: server.name, url: server.url, transport: 'http', headers: [] }
    : { name: server.name, command: server.command, args: server.args, env: [] }
}

export function McpServersPane({
  target: given,
  hostName,
  onOpenServer
}: {
  target: RuntimeClientTarget
  hostName: string
  /** `enterKey`: opened from the row's Enter key action, to land on Headers. */
  onOpenServer: (id: string, title: string, intent?: { enterKey: true }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const confirm = useConfirmationDialog()
  const target = useStableMcpTarget(given)
  const mountedRef = useMountedRef()
  const servers = useMcpServers(target, true)
  const { list, discovered, problems, error, refreshing, checkingProblems } = servers
  const { agents } = useMcpServerAgents(target)
  const { workspaces } = useMcpHostWorkspaces(target, list?.projectBoundBotHomeKeys)
  const [adding, setAdding] = useState(false)
  const [signingIn, setSigningIn] = useState<McpSignInServer | null>(null)
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set())
  const [copyProgress, setCopyProgress] = useState<McpCopyProgress | null>(null)
  const copyingRef = useRef(false)

  const refresh = async () => {
    if (await servers.refresh()) {
      toast.success(t('web.mygo.refreshed', 'Refreshed'))
    }
  }

  const errorBanner = error ? (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3"
      role="alert"
    >
      <p className="min-w-0 flex-1 text-sm text-destructive">{error}</p>
      <Button variant="outline" size="sm" disabled={refreshing} onClick={refresh}>
        <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
        {t('settings.mcpServers.retry', 'Retry')}
      </Button>
    </div>
  ) : null
  if (!list) {
    return (
      errorBanner ?? (
        <div role="status" className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <span>{t('settings.mcpServers.loading', 'Reading MCP servers…')}</span>
        </div>
      )
    )
  }

  const isRelay = isMygoRelaySettingsTarget(target)
  const own = list.servers.filter((server) => !server.plugin)
  const fromPlugins = list.servers.filter((server) => server.plugin)
  const summary = (server: McpServerView): string => {
    const agentWords = mcpAgentsSummary(server, agents, t)
    const where = summarizeMcpWorkspaces(server.workspaces, workspaces)
    return where.kind === 'all'
      ? agentWords
      : `${agentWords} · ${mcpWorkspacesSummaryText(where, t)}`
  }
  const row = (server: McpServerView, line: string): React.JSX.Element => {
    const title = mcpServerTitle(server.name)
    return (
      <McpServerListRow
        key={server.id}
        name={server.name}
        detail={server.detail}
        line={line}
        status={mcpServerStatus(server, problems[server.id], hostName, t)}
        summary={summary(server)}
        onOpen={() => onOpenServer(server.id, title)}
        onSignIn={
          !selfHosted && !isRelay && mcpServerNeedsSignIn(server)
            ? () => setSigningIn({ id: server.id, name: server.name, detail: server.detail })
            : undefined
        }
        onEnterKey={
          !isRelay && mcpServerKeyMissing(server) && !server.plugin
            ? () => onOpenServer(server.id, title, { enterKey: true })
            : undefined
        }
      />
    )
  }

  const runCopyFromLocal = (localIds: readonly string[], localName: string): void => {
    if (copyingRef.current || localIds.length === 0) {
      return
    }
    copyingRef.current = true
    setCopyProgress({ done: 0, total: localIds.length, fromHost: localName })
    let copied = 0
    void (async () => {
      for (const id of localIds) {
        const details = await readMcpServerDetails(LOCAL, id)
        await addMcpServer(target, { config: withoutSecrets(details) })
        copied += 1
        if (mountedRef.current) {
          setCopyProgress({ done: copied, total: localIds.length, fromHost: localName })
        }
      }
      await showMcpServerChangeToast(
        target,
        t('settings.mcpServers.empty.copied', 'Copied {{count}} servers from {{host}}', {
          count: copied,
          host: localName,
          defaultValue_one: 'Copied {{count}} server from {{host}}'
        })
      )
    })()
      .catch((caught: unknown) => {
        const reason = botToolErrorMessage(caught)
        if (copied > 0) {
          toast.error(
            t(
              'settings.mcpServers.empty.copiedPartial',
              'Copied {{copied}} of {{total}} servers before an error: {{reason}}',
              { copied, total: localIds.length, reason }
            )
          )
        } else {
          toast.error(reason)
        }
      })
      .finally(() => {
        copyingRef.current = false
        if (mountedRef.current) {
          setCopyProgress(null)
        }
      })
  }

  const runImport = (servers: readonly DiscoveredMcpServer[], mode: 'move' | 'copy'): void => {
    const keys = servers.map((server) => server.key)
    setMoving((current) => new Set([...current, ...keys]))
    let imported = 0
    void (async () => {
      // One at a time: each move edits the same agent files.
      for (const server of servers) {
        await importMcpServer(target, server, mode)
        imported += 1
      }
      const title =
        mode === 'copy'
          ? t('settings.mcpServers.found.copied', 'Copied {{name}} to Orca', {
              name: mcpServerTitle(servers[0]?.name ?? '')
            })
          : imported === 1
            ? t('settings.mcpServers.found.moved', 'Moved {{name}} to Orca', {
                name: mcpServerTitle(servers[0]?.name ?? '')
              })
            : t('settings.mcpServers.found.movedMany', 'Moved {{count}} servers to Orca', {
                count: imported,
                defaultValue_one: 'Moved {{count}} server to Orca'
              })
      await showMcpServerChangeToast(target, title)
    })()
      .catch((caught: unknown) => {
        const reason = botToolErrorMessage(caught)
        if (imported > 0) {
          toast.error(
            t(
              'settings.mcpServers.found.movedPartial',
              'Moved {{moved}} of {{total}} servers before an error: {{reason}}',
              { moved: imported, total: servers.length, reason }
            )
          )
        } else {
          toast.error(reason)
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setMoving((current) => new Set([...current].filter((key) => !keys.includes(key))))
        }
      })
  }
  const move = async (servers: readonly DiscoveredMcpServer[]): Promise<void> => {
    const one = servers.length === 1 ? servers[0] : undefined
    const agentNames = mcpAgentNames(
      [...new Set(servers.flatMap((server) => mcpMoveRemovesFrom(server)))],
      locale
    )
    const ok = await confirm({
      title: one
        ? t('settings.mcpServers.move.title', 'Move {{name}} to Orca?', {
            name: mcpServerTitle(one.name)
          })
        : t('settings.mcpServers.move.allTitle', 'Move {{count}} servers to Orca?', {
            count: servers.length,
            defaultValue_one: 'Move {{count}} server to Orca?'
          }),
      description: one
        ? t(
            'settings.mcpServers.move.line',
            'Add or reuse this host’s server entry. Orca tries to remove eligible copies from the settings for {{agents}}. It backs up each file before editing it.',
            { agents: agentNames }
          )
        : t(
            'settings.mcpServers.move.allLine',
            'Move one server at a time, stopping on failure. Orca adds or reuses each host entry and tries to remove eligible copies from the settings for {{agents}}. It backs up each file before editing it.',
            { agents: agentNames }
          ),
      confirmLabel: t('settings.mcpServers.move.confirm', 'Move')
    })
    if (ok) {
      runImport(servers, 'move')
    }
  }

  const movable = discovered.filter(
    (server) => server.movable && mcpMoveRemovesFrom(server).length > 0
  )
  const foundAgents = mcpAgentNames(
    [...new Set(discovered.flatMap((server) => server.agents))],
    locale
  )
  const canOpenLocalFile = target.kind === 'local' && !isPairedWebClientWindow()
  const openLocalFile = async (path: string): Promise<void> => {
    const opened = await window.api.shell.openFilePath(path, getRuntimeTargetHostId(target))
    if (opened === false) {
      toast.error(
        t(
          'auto.components.terminal.pane.TerminalLinkActionPopover.openFailed',
          "Failed to open '{{value0}}'.",
          { value0: basename(path) }
        )
      )
    }
  }
  const firstRun = own.length === 0 && discovered.length > 0
  const isBusyRefreshing = refreshing || checkingProblems
  const refreshButton = (
    <Button variant="ghost" size="xs" disabled={isBusyRefreshing} onClick={refresh}>
      <RefreshCw className={isBusyRefreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
      {t('settings.mcpServers.refresh', 'Refresh')}
    </Button>
  )
  const foundTitle = t('settings.mcpServers.found.title', 'In your agents')
  const foundGroup =
    discovered.length > 0 ? (
      <SettingsGroup
        title={foundTitle}
        description={
          firstRun
            ? t('settings.mcpServers.found.summary', 'Found {{count}} servers in {{agents}}', {
                count: discovered.length,
                agents: foundAgents,
                defaultValue_one: 'Found {{count}} server in {{agents}}'
              })
            : undefined
        }
        action={
          !isRelay && firstRun && movable.length > 1 ? (
            <Button
              variant="outline"
              size="sm"
              disabled={moving.size > 0}
              onClick={() => void move(movable)}
            >
              {t('settings.mcpServers.found.moveAll', 'Move all to Orca')}
            </Button>
          ) : undefined
        }
      >
        <SettingsGroupScrollRows preserveRowState rowCount={discovered.length} label={foundTitle}>
          {discovered.map((server) => (
            <McpDiscoveredRow
              key={server.key}
              server={server}
              busy={isRelay || moving.has(server.key)}
              onMove={() => !isRelay && void move([server])}
              onCopy={() => !isRelay && runImport([server], 'copy')}
              onOpenFile={
                canOpenLocalFile && !isRelay ? (path) => void openLocalFile(path) : undefined
              }
            />
          ))}
        </SettingsGroupScrollRows>
      </SettingsGroup>
    ) : null
  const empty = own.length === 0 && fromPlugins.length === 0 && discovered.length === 0
  const yoursTitle = t('settings.mcpServers.yours', 'Yours')
  const fromPluginsTitle = t('settings.mcpServers.fromPlugins', 'From plugins')

  return (
    <>
      {isRelay ? <RelaySettingsNotice /> : null}
      {errorBanner}
      {copyProgress ? <McpCopyProgressBanner progress={copyProgress} /> : null}
      {empty ? (
        <McpEmptyHost
          target={target}
          hostName={hostName}
          copying={copyProgress !== null}
          refreshing={isBusyRefreshing}
          readOnly={isRelay}
          onAdd={() => setAdding(true)}
          onRefresh={refresh}
          onCopyFromLocal={runCopyFromLocal}
        />
      ) : (
        <>
          {firstRun ? foundGroup : null}
          <SettingsGroup title={yoursTitle} action={refreshButton}>
            <SettingsGroupScrollRows preserveRowState rowCount={own.length} label={yoursTitle}>
              {own.map((server) => row(server, mcpServerLine(server)))}
            </SettingsGroupScrollRows>
            {!isRelay && (
              <McpAddServerRow
                label={t('settings.mcpServers.addServer', 'Add a server')}
                onOpen={() => setAdding(true)}
              />
            )}
          </SettingsGroup>
          {fromPlugins.length > 0 && (
            <SettingsGroup title={fromPluginsTitle}>
              <SettingsGroupScrollRows
                preserveRowState
                rowCount={fromPlugins.length}
                label={fromPluginsTitle}
              >
                {fromPlugins.map((server) => row(server, server.plugin?.name ?? ''))}
              </SettingsGroupScrollRows>
            </SettingsGroup>
          )}
          {firstRun ? null : foundGroup}
        </>
      )}
      {!isRelay && (
        <McpServersAddDialog
          target={target}
          servers={list.servers}
          open={adding}
          onOpenChange={setAdding}
          onSignIn={selfHosted ? undefined : setSigningIn}
          onManage={(server) => onOpenServer(server.id, mcpServerTitle(server.name))}
        />
      )}
      {!selfHosted && !isRelay && (
        <McpServerSignInDialog
          target={target}
          hostName={hostName}
          server={signingIn}
          onClose={() => setSigningIn(null)}
        />
      )}
    </>
  )
}
