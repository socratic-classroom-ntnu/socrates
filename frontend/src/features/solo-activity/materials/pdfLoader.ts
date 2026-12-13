/**
 * pdf.js, loaded only when a student opens a PDF (it is large). The legacy build keeps older
 * school tablets working; the worker is served as its own file next to the bundle.
 */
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
  const task = pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, enableXfa: false })
  return await task.promise as unknown as PdfDocument
}
