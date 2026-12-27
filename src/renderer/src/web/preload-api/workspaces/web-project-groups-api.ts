import type { ProjectGroupsApi } from '../../../../../preload/api/projects/repository-api'
import type { GroupHookCheckResult } from '../../../../../shared/project/groups/project-group-hooks'
import type {
  NestedRepoScanResult,
  ProjectGroup,
  ProjectGroupImportResult
} from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export function createWebProjectGroupsApi(): ProjectGroupsApi {
  return {
    checkHooks: (args) => callRuntimeResult<GroupHookCheckResult>('projectGroup.checkHooks', args),
    list: async () => {
      const result = await callRuntimeResult<{ groups?: ProjectGroup[] }>('projectGroup.list', null)
      return Array.isArray(result?.groups) ? result.groups : []
    },
    create: async (args) => {
      const result = await callRuntimeResult<{ group: ProjectGroup }>('projectGroup.create', args)
      return result.group
    },
    update: async (args) => {
      const result = await callRuntimeResult<{ group: ProjectGroup | null }>(
        'projectGroup.update',
        args
      )
      return result.group ?? null
    },
    updateMany: async (args) => {
      const result = await callRuntimeResult<{ groups: ProjectGroup[] | null }>(
        'projectGroup.updateMany',
        args
      )
      return result.groups ?? null
    },
    delete: async (args) => {
      const result = await callRuntimeResult<{ deleted?: boolean }>('projectGroup.delete', args)
      return result?.deleted === true
    },
    upgradeToMultiRepoProject: async () => ({ upgraded: false }),
    moveProject: async (args) => {
      const result = await callRuntimeResult<{ repo?: Repo | null }>(
        'projectGroup.moveProject',
        args
      )
      return result?.repo ?? null
    },
    scanNested: (args) => callRuntimeResult<NestedRepoScanResult>('projectGroup.scanNested', args),
    cancelNestedScan: async () => false,
    onNestedScanProgress: () => noopUnsubscribe,
    importNested: (args) =>
      callRuntimeResult<ProjectGroupImportResult>('projectGroup.importNested', args)
  }
}
