import { focusedWindow } from '../../window/app-window-registry'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { translateMain } from '../../i18n/main-i18n'
import { dialog } from 'electron'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { importPetBundleFromPath } from './pet-operations'

export async function importPetBundle(
  event: Electron.IpcMainInvokeEvent
): Promise<CustomPet | null> {
  const senderWindow = resolveSenderWindow(event.sender) ?? focusedWindow()?.window ?? null
  // Finder may select pet.json inside the bundle; accept it and use its parent.
  const options: Electron.OpenDialogOptions = {
    title: translateMain('native.dialog.importPetBundle', 'Pick a .codex-pet bundle'),
    properties: ['openFile', 'openDirectory', 'treatPackageAsDirectory']
  }
  const result = senderWindow
    ? await dialog.showOpenDialog(senderWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return importPetBundleFromPath(result.filePaths[0])
}
