import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type {
  ScopedExternalManagerActionRequest,
  ScopedExternalManagerListRequest
} from '../../../../../shared/automations/external/external-automation-scope'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import {
  AutomationSnapshotWorkspaceNameParam,
  ExternalAutomationRequestParam
} from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import { ExternalAutomationManagerCache } from '../../../../automations/external-managers/external-automation-manager-cache'
import { ExternalAutomationProbeScheduler } from '../../../../automations/external-managers/external-automation-probe-scheduler'
import { createScopedExternalAutomations } from '../../../../automations/external-managers/scoped-external-automations'
import { agentCliConsentOwner } from '../../../host-runtime-capabilities'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

const probeScheduler = new ExternalAutomationProbeScheduler()
const managerCache = new ExternalAutomationManagerCache()

function scopedFor(context: RpcContext) {
  const store = agentCliConsentOwner(context.runtime)?.store
  return createScopedExternalAutomations({
    registry: { getSshTargets: () => store?.getSshTargets() ?? [] },
    scheduler: probeScheduler,
    cache: managerCache
  })
}

function requireCapturedOwner<T extends { owner?: AutomationOwnerRef | null }>(
  request: T | null | undefined
): T {
  const owner = request?.owner
  if (!request || !owner || !owner.authority || !owner.selector) {
    throw new InvalidArgumentError(
      'An automation owner is required for external automation requests.'
    )
  }
  return request
}

export const EXTERNAL_AUTOMATION_METHODS = [
  defineMethod({
    name: 'automations.listExternalManagerForOwner',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ExternalAutomationRequestParam,
    handler: async (params, context) =>
      scopedFor(context).listManager(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requireCapturedOwner validates owner before forwarding to scoped external automations.
        requireCapturedOwner(params as unknown as ScopedExternalManagerListRequest)
      )
  }),
  defineMethod({
    name: 'automations.runExternalActionForOwner',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ExternalAutomationRequestParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can run external automation actions.')
      }
      await scopedFor(context).runAction(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: requireCapturedOwner validates owner before forwarding to scoped external automations.
        requireCapturedOwner(params as unknown as ScopedExternalManagerActionRequest)
      )
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'automations.retainExternalScopes',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ExternalAutomationRequestParam,
    handler: (params) => {
      const owners: AutomationOwnerRef[] = []
      if (Array.isArray(params.owners)) {
        for (const item of params.owners) {
          if (item && typeof item === 'object' && 'authority' in item && 'selector' in item) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified authority and selector fields above.
            owners.push(item as AutomationOwnerRef)
          }
        }
      }
      probeScheduler.retainScopes(owners.map(ownerKey))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'automations.snapshotWorkspaceName',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AutomationSnapshotWorkspaceNameParam,
    handler: (params, context) => {
      const store = agentCliConsentOwner(context.runtime)?.store
      const host = parseExecutionHostId(params.hostId)
      const count =
        store && host
          ? store.parts.automations.snapshotAutomationRunWorkspaceDisplayName(
              hostWorktreeTarget({ id: params.workspaceId, hostId: host.id }),
              params.displayName
            )
          : 0
      return { count }
    }
  })
]
