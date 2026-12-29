import { isMygoEditorOwner } from '@/lib/files/os-open/external-editor-open-capability'
import {
  BUILT_IN_EDITOR_COMMANDS,
  DEFAULT_OPEN_IN_APPLICATIONS
} from '../../../../../shared/editor/launch/open-in-applications'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { readJson, SETTINGS_STORAGE_KEY } from '../web-storage'
import { hasMygo, invokeMygo } from '../mygo'
import type { PreloadApi } from '../../../../../preload/api-types'
import { MAX_REPO_ICON_UPLOAD_BYTES } from '#shared/repository/appearance/repo-icon'
import {
  repoIconPickFailure,
  type RepoIconPickResult
} from '#shared/repository/appearance/repo-icon-pick-failure-copy'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { resolveRuntimeFilePath } from '../workspaces/web-runtime-worktree-catalog'

async function pathExistsOnRuntime(path: string): Promise<boolean> {
  try {
    await resolveRuntimeFilePath(path)
    return true
  } catch {
    return false
  }
}

/** The browser's file picker; resolves empty when the user cancels it. */
function pickBrowserFiles(options: { multiple: boolean; accept?: string }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = options.multiple
    input.accept = options.accept ?? ''
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.click()
  })
}

/** Follows the desktop's `shell:pickRepoIconImage`, for a file the browser picked. */
async function pickRepoIconImage(): Promise<RepoIconPickResult> {
  const [file] = await pickBrowserFiles({ multiple: false, accept: 'image/png,.png' })
  if (!file) {
    return null
  }
  // Why: `accept` is only a hint, and a browser may report no type for a .png.
  if (file.type ? file.type !== 'image/png' : !/\.png$/i.test(file.name)) {
    return repoIconPickFailure('notPng')
  }
  if (file.size > MAX_REPO_ICON_UPLOAD_BYTES) {
    return repoIconPickFailure('tooLarge')
  }
  return { dataUrl: `data:image/png;base64,${await blobToBase64(file)}`, fileName: file.name }
}

export function createShellApi(): NonNullable<Partial<PreloadApi>['shell']> {
  const openResult = { ok: true } as const
  const editors = () =>
    readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {}).openInApplications
  const local = async (
    path: string,
    owner: string,
    op = 'open.editor',
    editor?: string
  ): Promise<void> => {
    if (!isMygoEditorOwner(owner)) {
      throw new Error('Cannot open a remote path locally')
    }
    await invokeMygo(
      op,
      op === 'open.editor'
        ? JSON.stringify({ path, editor: editor ?? editors()?.[0]?.command })
        : path
    )
  }
  return {
    openPath: (path, owner) =>
      hasMygo()
        ? local(path, owner)
        : Promise.resolve(window.open(path, '_blank', 'noopener,noreferrer') as never),
    openInFileManager: async (path, owner) => {
      if (hasMygo()) {
        await local(path, owner, 'open.folder')
      }
      return openResult
    },
    openInExternalEditor: async (request) => {
      if (!isMygoEditorOwner(request.ownerHostId) || request.connectionId) {
        return { ok: false, reason: 'remote-runtime-unsupported' }
      }
      const editor =
        request.openInApplicationId !== undefined
          ? (editors() ?? DEFAULT_OPEN_IN_APPLICATIONS).find(
              (app) => app.id === request.openInApplicationId
            )?.command
          : request.builtInEditorId
            ? BUILT_IN_EDITOR_COMMANDS[request.builtInEditorId]
            : request.command
      if (
        (request.openInApplicationId !== undefined ||
          request.builtInEditorId ||
          request.command !== undefined) &&
        !editor
      ) {
        return { ok: false, reason: 'launch-failed' }
      }
      try {
        await local(request.path, request.ownerHostId, 'open.editor', editor)
        return openResult
      } catch {
        return { ok: false, reason: 'launch-failed' }
      }
    },
    openUrl: (url) =>
      hasMygo()
        ? invokeMygo<void>('open.url', url)
        : Promise.resolve(window.open(url, '_blank', 'noopener,noreferrer') as never),
    openMailto: (url) => (hasMygo() ? invokeMygo<void>('open.url', url) : Promise.resolve()),
    openForwardedUrl: async (request) => {
      if (hasMygo()) {
        await invokeMygo<void>('open.url', request.url)
        return { opened: true, url: request.url, movedToIpv4: false }
      }
      return { opened: false }
    },
    confirmUncHostAccess: async () => 'cancel',
    openFilePath: (path, owner) =>
      hasMygo() ? local(path, owner).then(() => true) : Promise.resolve(false),
    openFileUri: (uri, owner) => {
      if (hasMygo()) {
        const url = new URL(uri)
        if (url.protocol !== 'file:' || url.host) {
          return Promise.resolve('failed')
        }
        return local(decodeURIComponent(url.pathname), owner).then(() => 'opened' as const)
      }
      window.open(uri, '_blank', 'noopener,noreferrer')
      return Promise.resolve('opened')
    },
    pathExists: async (path) => pathExistsOnRuntime(path),
    // Without this the fallback proxy answers `undefined` and the caller's batch rejects.
    pathsExist: (paths) => Promise.all(paths.map((path) => pathExistsOnRuntime(path))),
    pickAttachment: () => (hasMygo() ? invokeMygo('pick.file') : Promise.resolve(null)),
    // Tokens for the picked files, which the chat upload reads; a browser has no file paths.
    pickAttachments: async () =>
      holdBrowserAttachmentFiles(await pickBrowserFiles({ multiple: true })),
    pickImage: () => (hasMygo() ? invokeMygo('pick.image') : Promise.resolve(null)),
    pickRepoIconImage: () => (hasMygo() ? invokeMygo('pick.icon') : pickRepoIconImage()),
    pickAudio: () => (hasMygo() ? invokeMygo('pick.audio') : Promise.resolve(null)),
    pickDirectory: () => (hasMygo() ? invokeMygo('pick.directory') : Promise.resolve(null))
  }
}
