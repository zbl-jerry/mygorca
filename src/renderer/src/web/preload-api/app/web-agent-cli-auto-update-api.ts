import type { PreloadApi } from '../../../../../preload/api-types'
import type { AgentCliAutoUpdateState } from '../../../../../shared/updater/agent-cli-update-mode'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'

const EMPTY_STATE: AgentCliAutoUpdateState = {
  agent: 'claude',
  status: 'idle'
}

export function createWebAgentCliAutoUpdateApi(): PreloadApi['agentCliAutoUpdate'] {
  return {
    getState: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return EMPTY_STATE
      }
      try {
        return await callRuntimeResult<AgentCliAutoUpdateState>('agentCliUpdate.getState', null)
      } catch {
        return EMPTY_STATE
      }
    },
    evaluate: async () => {
      if (!requireActiveEnvironmentOrNull()) {
        return
      }
      await callRuntimeResult('agentCliUpdate.evaluate', null).catch(() => {})
    },
    answerCard: async (mode) => {
      if (!requireActiveEnvironmentOrNull()) {
        return { saved: false }
      }
      return callRuntimeResult<{ saved: boolean }>('agentCliUpdate.answerCard', { mode })
    },
    onChanged: () => noopUnsubscribe
  }
}
