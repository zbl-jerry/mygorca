import type {
  AutomationsApi,
  ExternalAutomationManagerResult
} from '../../../../../preload/api/automations/automation-api'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export function createWebAutomationsApi(): AutomationsApi {
  return {
    listExternalManagerForOwner: (request) =>
      callRuntimeResult<ExternalAutomationManagerResult>(
        'automations.listExternalManagerForOwner',
        request
      ),
    runExternalActionForOwner: async (request) => {
      await callRuntimeResult('automations.runExternalActionForOwner', request)
    },
    retainExternalScopes: async (request) => {
      await callRuntimeResult('automations.retainExternalScopes', request)
    },
    snapshotWorkspaceName: async (args) => {
      const result = await callRuntimeResult<{ count?: number }>(
        'automations.snapshotWorkspaceName',
        args
      )
      return typeof result?.count === 'number' ? result.count : 0
    },
    onChanged: () => noopUnsubscribe
  }
}
