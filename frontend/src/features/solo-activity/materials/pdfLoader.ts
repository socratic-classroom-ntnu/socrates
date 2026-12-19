/**
 * pdf.js, loaded only when a student opens a PDF (it is large). The legacy build keeps older
 * school tablets working; the worker is served as its own file next to the bundle.
 *
 * Chinese PDFs name their CMap (e.g. UniCNS-UCS2-H) instead of embedding it, and some PDFs use the
 * standard fonts without embedding them; pdf.js then fetches those by name, so without these URLs the
 * text renders blank. vite.config.js serves both folders from pdfjs-dist at /pdfjs/.
 */
export const PDFJS_CMAP_PATH = '/pdfjs/cmaps/'
export const PDFJS_STANDARD_FONT_PATH = '/pdfjs/standard_fonts/'

export interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number }
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number }; transform?: number[] }): { promise: Promise<void>; cancel(): void }
}

export interface PdfDocument {
  numPages: number
  getPage(number: number): Promise<PdfPage>
  destroy(): Promise<void>
}

export async function loadPdf(data: ArrayBuffer): Promise<PdfDocument> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  // No scripting, no eval: a teacher's PDF only needs to be drawn.
  // Absolute URLs: pdf.js may fetch these from inside the worker, where a relative path would resolve against the worker file.
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: new URL(PDFJS_CMAP_PATH, document.baseURI).href,
    cMapPacked: true,
    standardFontDataUrl: new URL(PDFJS_STANDARD_FONT_PATH, document.baseURI).href,
  })
  return await task.promise as unknown as PdfDocument
}
