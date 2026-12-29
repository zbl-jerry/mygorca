import {
  AgentHookEditParam,
  AgentHookRowsParam
} from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  readAgentHookRows,
  setAgentHookRow
} from '../../../../agent-hooks/installation/agent-hook-enable-result'
import { agentCliConsentOwner } from '../../../host-runtime-capabilities'
import { defineMethod, InvalidArgumentError } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export const AGENT_HOOK_SETTINGS_METHODS = [
  defineMethod({
    name: 'settings.getAgentHookRows',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentHookRowsParam,
    handler: async (params, context) => {
      const store = agentCliConsentOwner(context.runtime)?.store
      if (!store) {
        return { rows: [] }
      }
      return { rows: await readAgentHookRows(store, params.agents) }
    }
  }),
  defineMethod({
    name: 'settings.setAgentHookEnabled',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentHookEditParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can change agent status hooks.')
      }
      const store = agentCliConsentOwner(context.runtime)?.store
      if (!store) {
        throw new InvalidArgumentError('Agent status hook store is unavailable on this host.')
      }
      return { failed: await setAgentHookRow(store, params) }
    }
  })
]
