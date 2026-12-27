import type { PetApi } from '../../../../../preload/api/pets/pet-api'
import type { CustomPet } from '../../../../../shared/pets/pet-types'
import type { PetImportFailure } from '../../../../../shared/pets/pet-import-failure-copy'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { hasMygo, invokeMygo } from '../mygo'

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

export function createWebPetApi(): PetApi {
  return {
    import: async (): Promise<CustomPet | PetImportFailure | null> => {
      if (!hasMygo()) {
        return null
      }
      const filePath = await invokeMygo<string | null>('pick.image')
      if (!filePath) {
        return null
      }
      return callRuntimeResult<CustomPet | PetImportFailure | null>('pet.import', { filePath })
    },
    importPetBundle: async (): Promise<CustomPet | PetImportFailure | null> => {
      if (!hasMygo()) {
        return null
      }
      const filePath = await invokeMygo<string | null>('pick.directory')
      if (!filePath) {
        return null
      }
      return callRuntimeResult<CustomPet | PetImportFailure | null>('pet.importBundle', {
        filePath
      })
    },
    read: async (
      id: string,
      fileName: string,
      kind?: 'image' | 'bundle'
    ): Promise<ArrayBuffer | null> => {
      const result = await callRuntimeResult<{ base64?: string } | null>('pet.read', {
        id,
        fileName,
        ...(kind ? { kind } : {})
      })
      return result?.base64 ? base64ToArrayBuffer(result.base64) : null
    },
    delete: async (id: string, fileName: string, kind?: 'image' | 'bundle'): Promise<void> => {
      await callRuntimeResult('pet.delete', {
        id,
        fileName,
        ...(kind ? { kind } : {})
      })
    }
  }
}
