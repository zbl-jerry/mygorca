import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useEffect, useRef, useState } from 'react'
import { hasMygo } from '@/web/preload-api/mygo'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getDefaultWorkspaceCleanupRules,
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost,
  WORKSPACE_ARCHIVE_SUPPORTED,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { errorMessage } from '../../../../../shared/errors/error-message'

export { serializeWorkspaceCleanupRulesForHost }

/** `unsupported`: a host from before automatic cleanup, which neither reports nor accepts the rules. */
export type WorkspaceCleanupHostRules =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error'; message: string }
  | { state: 'ready'; rules: WorkspaceCleanupRules; supportsBotWorkspaces: boolean }

const HOST_SETTINGS_TIMEOUT_MS = 15_000

export function readWorkspaceCleanupHostRules(
  settings: Pick<HostSettingsReply, 'workspaceCleanupPolicy'>
): WorkspaceCleanupHostRules {
  const parsed = readHostWorkspaceCleanupRules(settings)
  if (!parsed.supported) {
    return { state: 'unsupported' }
  }
  return {
    state: 'ready',
    rules: parsed.rules,
    supportsBotWorkspaces: parsed.supportsBotWorkspaces
  }
}

function readRuntimeRules(owner: RuntimeClientTarget): Promise<WorkspaceCleanupHostRules> {
  return callRuntimeRpc(owner, 'settings.get', undefined, {
    timeoutMs: HOST_SETTINGS_TIMEOUT_MS
  }).then(
    (result): WorkspaceCleanupHostRules => {
      const host = readWorkspaceCleanupHostRules(result?.settings)
      // A normalized apply must never turn an unsupported archive action into deletion.
      if (
        hasMygo() &&
        host.state === 'ready' &&
        (!host.supportsBotWorkspaces ||
          (!WORKSPACE_ARCHIVE_SUPPORTED && host.rules.inactive.action === 'archive'))
      ) {
        return { state: 'unsupported' }
      }
      return host
    },
    (error: unknown): WorkspaceCleanupHostRules => ({
      state: 'error',
      message: errorMessage(error)
    })
  )
}

/** The rules belong to the host that owns the repos, so this reads and writes that host's settings. */
export function useWorkspaceCleanupHostRules(
  owner: RuntimeClientTarget | null,
  localSettings: Pick<GlobalSettings, 'workspaceCleanupPolicy'> | null,
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
): {
  hostRules: WorkspaceCleanupHostRules
  /** The host's rules as they are now; another client may have changed them since the last read. */
  readLatest: () => Promise<WorkspaceCleanupRules | null>
  reload: () => void
  update: (baseline: WorkspaceCleanupRules, rules: WorkspaceCleanupRules) => Promise<boolean>
} {
  const t = useTranslate()
  const environmentId = owner?.kind === 'environment' ? owner.environmentId : null
  const mygo = hasMygo()
  const runtimeBacked = !!owner && (mygo || environmentId !== null)
  const [remote, setRemote] = useState<{
    environmentId: string | null
    hostRules: WorkspaceCleanupHostRules
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const activeHostRef = useRef<{ environmentId: string | null; generation: number }>({
    environmentId,
    generation: 0
  })

  useEffect(() => {
    activeHostRef.current = { environmentId, generation: activeHostRef.current.generation + 1 }
    if (!runtimeBacked) {
      return
    }
    const { generation } = activeHostRef.current
    void readRuntimeRules(
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    ).then((hostRules) => {
      if (
        activeHostRef.current.environmentId === environmentId &&
        activeHostRef.current.generation === generation
      ) {
        setRemote({ environmentId, hostRules })
      }
    })
  }, [environmentId, runtimeBacked, attempt])

  const reportFailure = (error: unknown): void => {
    toast.error(
      t('components.settings.workspaceCleanup.updateFailed', "Couldn't save the cleanup rules."),
      { description: errorMessage(error) }
    )
  }
  const reportRetry = (): false => {
    reportFailure(new Error(t('components.settings.workspaceCleanup.retry', 'Try again')))
    return false
  }
  const reload = (): void => setAttempt((value) => value + 1)

  if (!owner) {
    return {
      hostRules: { state: 'unsupported' },
      readLatest: () => Promise.resolve(null),
      reload,
      update: () => Promise.resolve(false)
    }
  }
  if (!runtimeBacked) {
    const localRules = localSettings
      ? (localSettings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules())
      : null
    return {
      hostRules: localRules
        ? { state: 'ready', rules: localRules, supportsBotWorkspaces: true }
        : { state: 'loading' },
      // The store follows this app's settings as they change, so its copy is current.
      readLatest: () => Promise.resolve(localRules),
      reload,
      update: async (_baseline, rules) => {
        try {
          await updateLocalSettings({ workspaceCleanupPolicy: rules })
          return true
        } catch (error) {
          reportFailure(error)
          return false
        }
      }
    }
  }
  const currentRemote = remote?.environmentId === environmentId ? remote.hostRules : null
  const supportsBotWorkspaces =
    currentRemote?.state === 'ready' ? currentRemote.supportsBotWorkspaces : true
  return {
    hostRules: currentRemote ?? { state: 'loading' },
    readLatest: async () => {
      const requestGeneration = activeHostRef.current.generation
      const hostRules = await readRuntimeRules(owner)
      if (
        activeHostRef.current.environmentId !== environmentId ||
        activeHostRef.current.generation !== requestGeneration
      ) {
        return null
      }
      if (hostRules.state === 'error' && currentRemote?.state === 'ready') {
        toast.error(
          t(
            'components.settings.workspaceCleanup.previewFailed',
            "Couldn't check which workspaces this change matches."
          ),
          { description: hostRules.message }
        )
        return null
      }
      setRemote({ environmentId, hostRules })
      return hostRules.state === 'ready' ? hostRules.rules : null
    },
    reload,
    update: async (baseline, rules) => {
      const requestGeneration = activeHostRef.current.generation
      const isCurrentHost = () =>
        activeHostRef.current.environmentId === environmentId &&
        activeHostRef.current.generation === requestGeneration
      try {
        if (mygo) {
          const latest = await readRuntimeRules(owner)
          if (!isCurrentHost()) {
            return false
          }
          setRemote({ environmentId, hostRules: latest })
          if (
            latest.state !== 'ready' ||
            JSON.stringify(latest.rules) !== JSON.stringify(baseline)
          ) {
            return reportRetry()
          }
          // Empty selection commits under the runner’s guard without requesting any removals.
          const applied = await callRuntimeRpc(
            owner,
            'workspaceCleanup.applyRules',
            {
              expectedRules: baseline,
              rules,
              worktreeIds: [],
              timeoutMs: HOST_SETTINGS_TIMEOUT_MS
            },
            { timeoutMs: HOST_SETTINGS_TIMEOUT_MS * 2 }
          )
          if (applied.status !== 'done') {
            if (isCurrentHost()) {
              reload()
            }
            return reportRetry()
          }
          if (isCurrentHost()) {
            setRemote({ environmentId, hostRules: { ...latest, rules } })
          }
          return true
        }
        const result = await callRuntimeRpc(
          owner,
          'settings.update',
          {
            workspaceCleanupPolicy: serializeWorkspaceCleanupRulesForHost(
              rules,
              supportsBotWorkspaces
            )
          },
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        if (isCurrentHost()) {
          setRemote({ environmentId, hostRules: readWorkspaceCleanupHostRules(result.settings) })
        }
        return true
      } catch (error) {
        reportFailure(error)
        return false
      }
    }
  }
}
