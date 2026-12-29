import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
const target=process.env.SOCRATES_DEV_API_ORIGIN||'http://127.0.0.1:8000'

// pdf.js 讀中文 PDF（UniCNS-UCS2-H 這類 CMap）和沒嵌字型的 PDF 時，要用名字去抓 cmaps/standard_fonts 裡的檔案，
// 所以這兩個資料夾得以原檔名放在固定網址（/pdfjs/…，見 src/features/solo-activity/materials/pdfLoader.ts），不能進 hash 過的 bundle。
const pdfjsRoot=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const PDFJS_ASSET_DIRS=['cmaps','standard_fonts']
function pdfjsAssets(){
  return {
    name:'pdfjs-assets',
    configureServer(server){
      server.middlewares.use('/pdfjs',(req,res,next)=>{
        const [dir,file,...rest]=decodeURIComponent((req.url||'').split('?')[0]).split('/').filter(Boolean)
        if(rest.length||!PDFJS_ASSET_DIRS.includes(dir)||!file||!readdirSync(join(pdfjsRoot,dir)).includes(file))return next()
        res.setHeader('Content-Type','application/octet-stream')
        createReadStream(join(pdfjsRoot,dir,file)).pipe(res)
      })
    },
    generateBundle(){
      for(const dir of PDFJS_ASSET_DIRS)for(const file of readdirSync(join(pdfjsRoot,dir))){
        this.emitFile({type:'asset',fileName:`pdfjs/${dir}/${file}`,source:readFileSync(join(pdfjsRoot,dir,file))})
      }
    },
  }
}
export default defineConfig({plugins:[react(),pdfjsAssets()],server:{host:'0.0.0.0',port:5173,strictPort:true,proxy:{'/api':{target,changeOrigin:true,ws:true}}},preview:{host:'0.0.0.0',port:4173,strictPort:true},build:{sourcemap:true}})
