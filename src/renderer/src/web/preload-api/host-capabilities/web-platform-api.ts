import type { PreloadApi } from '../../../../../preload/api-types'
import { readMygoWindowMaterial } from '@/web/mygo'
import { getBrowserPlatform } from '../web-storage'

export function createWebPlatformApi(): Partial<PreloadApi> {
  return {
    platform: {
      get: () => ({
        platform: getBrowserPlatform(),
        osRelease: '',
        arch: '',
        shell: '',
        displayServer: null,
        windowMaterial: readMygoWindowMaterial()
      })
    }
  }
}
