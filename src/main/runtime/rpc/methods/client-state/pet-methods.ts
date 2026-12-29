import {
  PetFileParam,
  PetImportPathParam
} from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
// upward-import-ok: Electron-free pet file operations shared with IPC handlers.
import { readPetFile } from '../../../../ipc/pets/pet-file-read'
// upward-import-ok: Electron-free pet file operations shared with IPC handlers.
import {
  deletePetFile,
  importPetBundleFromPath,
  importPetImageFromPath,
  withPetImportFailure
} from '../../../../ipc/pets/pet-operations'
import { defineMethod, InvalidArgumentError } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export const PET_METHODS = [
  defineMethod({
    name: 'pet.import',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PetImportPathParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import a custom pet.')
      }
      return withPetImportFailure(() => importPetImageFromPath(params.filePath))
    }
  }),
  defineMethod({
    name: 'pet.importBundle',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PetImportPathParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can import a pet bundle.')
      }
      return withPetImportFailure(() => importPetBundleFromPath(params.filePath))
    }
  }),
  defineMethod({
    name: 'pet.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PetFileParam,
    handler: async (params) => {
      const buffer = await readPetFile(params.id, params.fileName, params.kind)
      if (!buffer) {
        return null
      }
      return { base64: Buffer.from(buffer).toString('base64') }
    }
  }),
  defineMethod({
    name: 'pet.delete',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PetFileParam,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can delete a custom pet.')
      }
      await deletePetFile(params.id, params.fileName, params.kind)
      return { ok: true as const }
    }
  })
]
