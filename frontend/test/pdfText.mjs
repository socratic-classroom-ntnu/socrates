// 給 src/features/solo-activity/materials/pdfLoader.test.ts 用：在 Node 用 pdfjs-dist 抽出 PDF 第一頁的文字。
// 用法：node test/pdfText.mjs <pdf> [with-cmaps|without-cmaps]，印出 JSON 字串。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const [file, mode] = process.argv.slice(2)
const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
// Node 22.3 以前 pdf.js 拿不到 fs，所以這裡自己讀檔；檔名規則與瀏覽器版（baseUrl + name + .bcmap）相同。
class FileCMapReader {
  constructor({ baseUrl, isCompressed }) { Object.assign(this, { baseUrl, isCompressed }) }
  async fetch({ name }) {
    return { cMapData: new Uint8Array(readFileSync(this.baseUrl + name + (this.isCompressed ? '.bcmap' : ''))), isCompressed: this.isCompressed }
  }
}
class FileStandardFontReader {
  constructor({ baseUrl }) { this.baseUrl = baseUrl }
  async fetch({ filename }) { return new Uint8Array(readFileSync(this.baseUrl + filename)) }
}
const assets = mode === 'with-cmaps'
  ? {
      cMapUrl: join(root, 'cmaps') + '/', cMapPacked: true, CMapReaderFactory: FileCMapReader,
      standardFontDataUrl: join(root, 'standard_fonts') + '/', StandardFontDataFactory: FileStandardFontReader,
    }
  : {}
const pdf = await getDocument({ data: new Uint8Array(readFileSync(file)), isEvalSupported: false, enableXfa: false, verbosity: 0, ...assets }).promise
const content = await (await pdf.getPage(1)).getTextContent()
process.stdout.write(JSON.stringify(content.items.map(item => item.str).join('')))
await pdf.destroy()
