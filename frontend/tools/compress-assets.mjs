/* global console, URL */
// build 之後把 dist/assets 的 JS、CSS 先壓成 .br（最高級）和 .gz，nginx 照 Accept-Encoding 直接送
// （deploy/stage/nginx.conf.template）。Cloudflare 即時壓縮用的等級低，主程式大約多 67 KB。
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const assets = new URL('../dist/assets/', import.meta.url).pathname
const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)
const names = (await readdir(assets)).filter(name => /\.(m?js|css)$/.test(name))

await Promise.all(names.map(async name => {
  const source = await readFile(join(assets, name))
  const packed = {
    br: await brotli(source, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length } }),
    gz: await gzip(source, { level: zlib.constants.Z_BEST_COMPRESSION }),
  }
  // 壓了沒變小的不寫：nginx 找不到就送原檔
  for (const [ext, data] of Object.entries(packed)) if (data.length < source.length) await writeFile(join(assets, `${name}.${ext}`), data)
}))
console.log(`compressed ${names.length} files in dist/assets`)
