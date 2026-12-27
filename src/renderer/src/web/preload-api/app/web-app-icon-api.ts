import type { AppIconApi } from '../../../../../preload/api/window-ui/app-icon-api'
import type { CustomAppIconImportResult } from '../../../../../shared/app-lifecycle/identity/app-icon'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { hasMygo, invokeMygo } from '../mygo'

export function createWebAppIconApi(): AppIconApi {
  return {
    importCustom: async (): Promise<CustomAppIconImportResult | null> => {
      if (!hasMygo()) {
        return null
      }
      const filePath = await invokeMygo<string | null>('pick.image')
      if (!filePath) {
        return null
      }
      return callRuntimeResult<CustomAppIconImportResult>('appIcon.importCustom', { filePath })
    },
    readCustomPreview: async (): Promise<string | null> => {
      try {
        const result = await callRuntimeResult<{ previewDataUrl?: string | null }>(
          'appIcon.readCustomPreview',
          null
        )
        return result?.previewDataUrl ?? null
      } catch {
        return null
      }
    },
    removeCustom: async (): Promise<void> => {
      await callRuntimeResult('appIcon.removeCustom', null)
    }
  }
}
