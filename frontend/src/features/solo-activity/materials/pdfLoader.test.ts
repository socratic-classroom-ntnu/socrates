import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadPdf, PDFJS_CMAP_PATH, PDFJS_STANDARD_FONT_PATH } from './pdfLoader'

const getDocument = jest.fn(() => ({ promise: Promise.resolve({ numPages: 1 }) }))
jest.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {}, getDocument }))
jest.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.min.mjs' }), { virtual: true })

const frontend = join(__dirname, '../../../..')
const fixture = join(frontend, 'test/fixtures/chinese-unicns.pdf')

function extractText(mode: 'with-cmaps' | 'without-cmaps'): string {
  // pdf.js only runs as ESM, so the extraction runs in its own Node process.
  const out = execFileSync(process.execPath, [join(frontend, 'test/pdfText.mjs'), fixture, mode], { cwd: frontend, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return JSON.parse(out.trim().split('\n').pop())
}

describe('loadPdf', () => {
  it('points pdf.js at the packed CMaps and standard fonts, with absolute URLs', async () => {
    await loadPdf(new ArrayBuffer(4))

    expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({
      cMapUrl: `${window.location.origin}${PDFJS_CMAP_PATH}`,
      cMapPacked: true,
      standardFontDataUrl: `${window.location.origin}${PDFJS_STANDARD_FONT_PATH}`,
      isEvalSupported: false,
      enableXfa: false,
    }))
  })

  it('serves the folders pdf.js asks for by name (vite.config.js copies them to /pdfjs/)', () => {
    const pdfjs = join(frontend, 'node_modules/pdfjs-dist')
    expect(PDFJS_CMAP_PATH).toBe('/pdfjs/cmaps/')
    expect(PDFJS_STANDARD_FONT_PATH).toBe('/pdfjs/standard_fonts/')
    expect(existsSync(join(pdfjs, 'cmaps/UniCNS-UCS2-H.bcmap'))).toBe(true)
    expect(existsSync(join(pdfjs, 'standard_fonts/LiberationSans-Regular.ttf'))).toBe(true)
  })

  it('reads the text of a Chinese PDF that names its CMap (UniCNS-UCS2-H) only when the CMaps are given', () => {
    expect(extractText('without-cmaps')).toBe('')
    expect(extractText('with-cmaps')).toBe('中文')
  })
})
