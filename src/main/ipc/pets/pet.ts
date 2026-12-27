import { focusedWindow } from '../../window/app-window-registry'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { translateMain } from '../../i18n/main-i18n'
import { dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { importPetBundle } from './pet-bundle-import'
import { readPetFile } from './pet-file-read'
import { deletePetFile, importPetImageFromPath, withPetImportFailure } from './pet-operations'

// Validate untrusted IPC shape before resolvePetFile applies path constraints.
const PetFileRequestSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    fileName: z.string(),
    kind: z.enum(['image', 'bundle']).optional()
  })
)

export function registerPetHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('pet:import', (event) =>
    withPetImportFailure(async (): Promise<CustomPet | null> => {
      const senderWindow = resolveSenderWindow(event.sender) ?? focusedWindow()?.window ?? null
      const options: Electron.OpenDialogOptions = {
        title: translateMain('native.dialog.pickPet', 'Pick pet'),
        properties: ['openFile'],
        // APNG uses .png; its missing macOS UTI can hide other formats when listed separately.
        filters: [
          {
            name: translateMain('native.dialog.petImage', 'Pet image'),
            extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']
          }
        ]
      }
      const result = senderWindow
        ? await dialog.showOpenDialog(senderWindow, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      return importPetImageFromPath(result.filePaths[0])
    })
  )

  ipc.handle('pet:importPetBundle', (event) => withPetImportFailure(() => importPetBundle(event)))

  ipc.handle(
    'pet:read',
    async (
      _event,
      id: string,
      fileName: string,
      kind?: 'image' | 'bundle'
    ): Promise<ArrayBuffer | null> => {
      let parsed: z.infer<typeof PetFileRequestSchema>
      try {
        parsed = PetFileRequestSchema.parse({ id, fileName, kind })
      } catch {
        throw new Error('Invalid pet:read arguments')
      }
      return readPetFile(parsed.id, parsed.fileName, parsed.kind)
    }
  )

  ipc.handle(
    'pet:delete',
    async (_event, id: string, fileName: string, kind?: 'image' | 'bundle'): Promise<void> => {
      let parsed: z.infer<typeof PetFileRequestSchema>
      try {
        parsed = PetFileRequestSchema.parse({ id, fileName, kind })
      } catch {
        throw new Error('Invalid pet:delete arguments')
      }
      await deletePetFile(parsed.id, parsed.fileName, parsed.kind)
    }
  )
}
