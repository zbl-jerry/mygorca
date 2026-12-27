import type { ExportApi } from '../../../../../preload/api/filesystem/filesystem-api'
import {
  pdfExportFailure,
  type PdfExportResult
} from '../../../../../shared/document-preview/pdf-export-failure-copy'

export function createWebExportApi(): ExportApi {
  return {
    htmlToPdf: async ({ html, title }): Promise<PdfExportResult> => {
      if (!html.trim()) {
        return pdfExportFailure('noContent')
      }
      if (typeof document === 'undefined') {
        return pdfExportFailure('failed')
      }
      const iframe = document.createElement('iframe')
      iframe.setAttribute('aria-hidden', 'true')
      iframe.style.position = 'fixed'
      iframe.style.width = '0'
      iframe.style.height = '0'
      iframe.style.border = '0'
      iframe.style.opacity = '0'
      iframe.style.pointerEvents = 'none'
      document.body.appendChild(iframe)
      try {
        const frameDoc = iframe.contentDocument
        const frameWin = iframe.contentWindow
        if (!frameDoc || !frameWin) {
          return pdfExportFailure('failed')
        }
        frameDoc.open()
        frameDoc.write(html)
        frameDoc.close()
        if (title) {
          frameDoc.title = title
        }
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 120)
        })
        frameWin.focus()
        frameWin.print()
        // Native print dialog owns saving to PDF; return cancelled so no false file-path toast shows.
        return { success: false, cancelled: true }
      } catch (error) {
        return error instanceof Error
          ? { success: false, error: error.message }
          : pdfExportFailure('failed')
      } finally {
        window.setTimeout(() => iframe.remove(), 1_000)
      }
    }
  }
}
