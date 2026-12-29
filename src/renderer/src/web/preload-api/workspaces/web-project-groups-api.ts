import type { ProjectGroupsApi } from '../../../../../preload/api/projects/repository-api'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export function createWebProjectGroupsApi(): ProjectGroupsApi {
  return {
    checkHooks: (args) => callRuntimeResult('projectGroup.checkHooks', args),
    list: async () => {
      const result = await callRuntimeResult('projectGroup.list', null)
      return Array.isArray(result?.groups) ? result.groups : []
    },
    create: async (args) => {
      const result = await callRuntimeResult<RpcResultByMethod['projectGroup.create']>(
        'projectGroup.create',
        args
      )
      return result.group
    },
    update: async (args) => {
      const result = await callRuntimeResult('projectGroup.update', args)
      return result.group ?? null
    },
    updateMany: async (args) => {
      const result = await callRuntimeResult('projectGroup.updateMany', args)
      return result.groups ?? null
    },
    delete: async (args) => {
      const result = await callRuntimeResult('projectGroup.delete', args)
      return result?.deleted === true
    },
    upgradeToMultiRepoProject: async () => ({ upgraded: false }),
    moveProject: async (args) => {
      const result = await callRuntimeResult<RpcResultByMethod['projectGroup.moveProject']>(
        'projectGroup.moveProject',
        args
      )
      return result?.repo ?? null
    },
    scanNested: (args) => callRuntimeResult('projectGroup.scanNested', args),
    cancelNestedScan: async () => false,
    onNestedScanProgress: () => noopUnsubscribe,
    importNested: (args) => callRuntimeResult('projectGroup.importNested', args)
  }
}
