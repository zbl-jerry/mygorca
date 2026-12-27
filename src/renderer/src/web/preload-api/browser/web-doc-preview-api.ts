import type { DocPreviewApi } from '../../../../../preload/api/document-preview/doc-preview-api'
import { noopUnsubscribe } from '../web-storage'

export function createWebDocPreviewApi(): DocPreviewApi['docPreview'] {
  return {
    mintGrant: async () => {
      throw new Error('Local document preview protocol requires the Electron desktop shell.')
    },
    revokeGrant: async () => false,
    authorizeDirectory: async () => false,
    onExternalLink: () => noopUnsubscribe,
    onLoadFailure: () => noopUnsubscribe
  }
}
