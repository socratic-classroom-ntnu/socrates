import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { defineConfig, transformWithEsbuild } from 'vite'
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
// 樣式表分兩份：第一包的（vite 照常產生）只有登入頁用的；其餘的程式（app/rest.tsx）換成一整份完整樣式表，
// 照「全部靜態 import」的順序接起來，載入後疊放順序和只有一包時一樣（app/styleOrder.test.ts）。
function splitStyles(){
  const css=new Map()
  let target
  return {
    name:'split-styles',
    apply:'build',
    configResolved(config){target=config.build.cssTarget},
    // index.html 裡那段外框樣式不算
    transform(code,id){if(id.endsWith('.css')&&!id.includes('html-proxy'))css.set(id,code)},
    generateBundle:{order:'pre',async handler(_,bundle){
      const chunks=Object.values(bundle).filter(file=>file.type==='chunk')
      const entry=chunks.find(chunk=>chunk.isEntry)
      const rest=chunks.find(chunk=>chunk.moduleIds.some(id=>id.endsWith('/src/app/rest.tsx')))
      const early=staticClosure(bundle,entry.fileName)
      const late=[...staticClosure(bundle,rest.fileName)].filter(name=>!early.has(name))
      const wanted=new Set([...early,...late].flatMap(name=>bundle[name].moduleIds))
      const seen=new Set(),sheets=[]
      const walk=id=>{
        if(seen.has(id))return
        seen.add(id)
        const info=this.getModuleInfo(id)
        info.importedIds.forEach(walk)
        if(id.endsWith('/src/app/loadRest.ts'))info.dynamicallyImportedIds.forEach(walk)
        if(css.has(id)&&wanted.has(id))sheets.push(css.get(id))
      }
      walk(entry.facadeModuleId)
      // 壓縮的目標跟 vite 自己用的一樣，不然 Safari 要的 -webkit- 前綴會被拿掉
      // 這裡拿到的 CSS 裡，url() 還是 vite 的佔位字（vite 要到它自己輸出 CSS 時才換掉），接起來的這份得自己換
      const publicUrls=new Map(publicFiles().map(url=>[createHash('sha256').update(url).digest('hex').slice(0,8),url]))
      const resolved=sheets.join('\n')
        .replace(/__VITE_PUBLIC_ASSET__([a-z\d]{8})__/g,(text,hash)=>publicUrls.get(hash)??text)
        .replace(/__VITE_ASSET__([\w$]+)__(?:\$_(.*?)__)?/g,(_,ref,query='')=>'/'+this.getFileName(ref)+query)
      const {code}=await transformWithEsbuild(resolved,'full.css',{loader:'css',minify:true,target,charset:'utf8'})
      this.emitFile({type:'asset',name:'full.css',source:code})
      // 其餘那幾塊自己的 CSS 都在完整那份裡，不再另外下載
      for(const name of late){
        const imported=bundle[name].viteMetadata.importedCss
        for(const file of imported)delete bundle[file]
        imported.clear()
      }
    }},
  }
}
function publicFiles(dir='public'){
  return readdirSync(dir,{withFileTypes:true}).flatMap(item=>item.isDirectory()
    ?publicFiles(join(dir,item.name)):[encodeURI('/'+join(dir,item.name).split(sep).slice(1).join('/'))])
}
// 開發伺服器照 import 執行順序插入樣式，其餘那份的會排到 styles.css 後面。先照原本的順序載一次
function devStyleOrder(){
  return {
    name:'dev-style-order',
    apply:'serve',
    transformIndexHtml(){
      return [{tag:'script',attrs:{type:'module'},children:"import '/src/ui/tokens.css';import '/src/ui/fonts.css';import '/src/app/rest.tsx'",injectTo:'head'}]
    },
  }
}
// 產出的 CSS 只要還有沒換掉的佔位字，圖片或字型就載不到：直接讓建置失敗
function noCssPlaceholders(){
  return {
    name:'no-css-placeholders',
    apply:'build',
    generateBundle:{order:'post',handler(_,bundle){
      for(const file of Object.values(bundle)){
        if(file.type!=='asset'||!file.fileName.endsWith('.css'))continue
        const left=String(file.source).match(/__VITE_\w+/g)
        if(left)this.error(`${file.fileName} still has ${left.length} unresolved placeholder(s): ${left[0]}`)
      }
    }},
  }
}
function staticClosure(bundle,start,seen=new Set()){
  const chunk=bundle[start]
  if(!chunk||seen.has(start))return seen
  seen.add(start)
  for(const next of chunk.imports)staticClosure(bundle,next,seen)
  return seen
}
// 第一個畫面：主樣式表移到 <body> 尾端（src/app/bootStyles.ts 會搬回 <head>），目前語言的檔案和主程式同時下載。
// 語言的挑法跟 src/i18n/locale.ts 的 resolveLocale 一樣；猜錯只是多下載一個檔。
function bootShell(){
  return {
    name:'boot-shell',
    transformIndexHtml:{order:'post',handler(html,{bundle}){
      if(!bundle)return
      const locales={}
      const chunks=Object.values(bundle).filter(file=>file.type==='chunk')
      for(const chunk of chunks){
        const match=chunk.facadeModuleId?.match(/\/i18n\/locales\/([^/]+)\/(login|rest)\.ts$/)
        if(match)(locales[match[1]]??={})[match[2]]='/'+chunk.fileName
      }
      const early=staticClosure(bundle,chunks.find(chunk=>chunk.isEntry).fileName)
      const rest=chunks.find(chunk=>chunk.moduleIds.some(id=>id.endsWith('/src/app/rest.tsx')))
      const assets={
        js:[...staticClosure(bundle,rest.fileName)].filter(name=>!early.has(name)).map(name=>'/'+name),
        css:'/'+Object.keys(bundle).find(name=>/\/full-[^/]+\.css$/.test(name)),
        locales,
      }
      const pick=`(function(f,a){var l,i,t,p;try{l=localStorage.getItem('socrates.locale')}catch(e){}
if(!f[l]){t=navigator.languages||[navigator.language];l=null
for(i=0;i<t.length&&!l;i++){p=String(t[i]).toLowerCase().split(/[-_]/)
l=p[0]=='en'||p[0]=='es'?p[0]:p[0]!='zh'?null:/^(hant|tw|hk|mo)$/.test(p[1])?'zh-Hant':/^(hans|cn|sg)$/.test(p[1])?'zh-Hans':null}}
function add(rel,href,as){var k=document.createElement('link');k.rel=rel;if(as)k.as=as;else k.crossOrigin='';k.href=href;document.head.appendChild(k)}
l=f[l||'zh-Hant'];add('modulepreload',l.login)
if(!/^\\/login\\/?$/i.test(location.pathname)){a.js.forEach(function(u){add('modulepreload',u)});add('modulepreload',l.rest);add('preload',a.css,'style')}})(${JSON.stringify(locales)},${JSON.stringify(assets)})`
      const styles=html.match(/<link rel="stylesheet"[^>]*>/g)||[]
      for(const tag of styles)html=html.replace(tag,'')
      html=html.replace('</body>',styles.join('')+'</body>')
      return {html,tags:[
        {tag:'script',attrs:{type:'application/json',id:'rest-assets'},children:JSON.stringify(assets),injectTo:'head'},
        {tag:'script',children:pick,injectTo:'head'},
      ]}
    }},
  }
}
export default defineConfig({plugins:[react(),pdfjsAssets(),pageAssets(),splitStyles(),devStyleOrder(),noCssPlaceholders(),bootShell()],server:{host:'0.0.0.0',port:5173,strictPort:true,proxy:{'/api':{target,changeOrigin:true,ws:true}}},preview:{host:'0.0.0.0',port:4173,strictPort:true},build:{sourcemap:true}})
