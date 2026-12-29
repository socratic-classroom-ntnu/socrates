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
// 每個按需載入的頁面要下載哪些檔案（扣掉主程式已經帶的），寫進 index.html 給 src/app/preloadPages.ts 預先下載。
// 放在 index.html 而不是 JS 裡：檔名帶 hash，而 index.html 每次都確認新版。
function pageAssets(){
  return {
    name:'page-assets',
    transformIndexHtml:{order:'post',handler(html,{bundle}){
      if(!bundle)return
      const chunks=Object.values(bundle).filter(file=>file.type==='chunk')
      const closure=(start,seen=new Set())=>{
        const chunk=bundle[start]
        if(!chunk||seen.has(start))return seen
        seen.add(start)
        for(const next of chunk.imports)closure(next,seen)
        return seen
      }
      const files=names=>[...names].flatMap(name=>[name,...bundle[name].viteMetadata.importedCss])
      const loaded=new Set(files(closure(chunks.find(chunk=>chunk.isEntry).fileName)))
      const pages={}
      for(const chunk of chunks){
        const page=chunk.isDynamicEntry&&chunk.facadeModuleId?.match(/\/src\/(features\/.+)\.tsx?$/)?.[1]
        if(page)pages[page]=[...new Set(files(closure(chunk.fileName)))].filter(name=>!loaded.has(name)).map(name=>'/'+name)
      }
      return {html,tags:[{tag:'script',attrs:{type:'application/json',id:'page-assets'},children:JSON.stringify(pages),injectTo:'body'}]}
    }},
  }
}
// 第一個畫面：主樣式表移到 <body> 尾端（src/app/bootStyles.ts 會搬回 <head>），目前語言的檔案和主程式同時下載。
// 語言的挑法跟 src/i18n/locale.ts 的 resolveLocale 一樣；猜錯只是多下載一個檔。
function bootShell(){
  return {
    name:'boot-shell',
    transformIndexHtml:{order:'post',handler(html,{bundle}){
      if(!bundle)return
      const files={}
      for(const chunk of Object.values(bundle)){
        const locale=chunk.type==='chunk'&&chunk.facadeModuleId?.match(/\/i18n\/locales\/([^/]+)\/index\.ts$/)?.[1]
        if(locale)files[locale]='/'+chunk.fileName
      }
      const pick=`(function(f){var l,i,t,p;try{l=localStorage.getItem('socrates.locale')}catch(e){}
if(!f[l]){t=navigator.languages||[navigator.language];l=null
for(i=0;i<t.length&&!l;i++){p=String(t[i]).toLowerCase().split(/[-_]/)
l=p[0]=='en'||p[0]=='es'?p[0]:p[0]!='zh'?null:/^(hant|tw|hk|mo)$/.test(p[1])?'zh-Hant':/^(hans|cn|sg)$/.test(p[1])?'zh-Hans':null}}
var k=document.createElement('link');k.rel='modulepreload';k.crossOrigin='';k.href=f[l||'zh-Hant'];document.head.appendChild(k)})(${JSON.stringify(files)})`
      const styles=html.match(/<link rel="stylesheet"[^>]*>/g)||[]
      for(const tag of styles)html=html.replace(tag,'')
      html=html.replace('</body>',styles.join('')+'</body>')
      return {html,tags:[{tag:'script',children:pick,injectTo:'head'}]}
    }},
  }
}
export default defineConfig({plugins:[react(),pdfjsAssets(),pageAssets(),bootShell()],server:{host:'0.0.0.0',port:5173,strictPort:true,proxy:{'/api':{target,changeOrigin:true,ws:true}}},preview:{host:'0.0.0.0',port:4173,strictPort:true},build:{sourcemap:true}})
