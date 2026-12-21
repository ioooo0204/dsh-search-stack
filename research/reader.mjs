import { request, cleanUrl, shared } from './network.mjs'
import { createHash,randomUUID } from 'node:crypto'
import { mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync } from 'node:fs'
import { join } from 'node:path'

const abstractFields='?'+new URLSearchParams({select:'id,title,is_retracted,abstract_inverted_index'})
export function abstractUrl(id){
  const key=typeof id==='string'&&id.match(/^https:\/\/openalex\.org\/(W\d{1,18})$/)?.[1]
  if(key)return 'https://api.openalex.org/works/'+key+abstractFields
}

function indexedAbstract(page){
  const fail=()=>{throw Object.assign(Error('Invalid or unavailable abstract'),{reason:'invalid abstract'})}
  if(!/^application\/json\b/i.test(page.type)||page.bytes.length>1000000)fail()
  const work=JSON.parse(page.text())
  const index=work?.abstract_inverted_index
  if(work?.is_retracted!==false||abstractUrl(work.id)!==page.url||!index||typeof index!=='object'||Array.isArray(index))fail()
  const tokens=[]
  let chars=0,count=0
  for(const [token,positions] of Object.entries(index)){
    if(!token.trim()||!Array.isArray(positions)||!positions.length)fail()
    for(const pos of positions){
      chars+=token.length+1
      if(chars>100000||!Number.isInteger(pos)||pos<0||pos>=10000||Object.hasOwn(tokens,pos))fail()
      tokens[pos]=token
      count++
    }
  }
  if(!count||count!==tokens.length)fail()
  return {content:tokens.join(' ')}
}

export function extract(load, html, base) {
  const $ = load(html)
  const title = $('head > title').first().text().trim().slice(0,200)
  $('script,style,noscript,template,nav,aside,footer,form,iframe,[hidden],[aria-hidden=true]').remove()
  $('[style]').each((_,node)=>{
    if(/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test($(node).attr('style')))
      $(node).remove()
  })
  const main = $('main,[role=main]').first()
  const articles=$('article').filter((_,node)=>!$(node).parents('article').length)
  const root = main.length ? main : articles.length ? articles : $('body')
  // Assign plain text through the DOM so decoded markup in alt labels stays literal.
  root.find('img,svg,math').each((_,node)=>{
    const el=$(node)
    let label
    if(node.name==='math'){
      label=el.attr('alttext')||el.find('annotation[encoding="application/x-tex"]').first().text()
      if(!label){el.find('annotation,annotation-xml').remove();return}
    }else if(node.name==='svg'){
      label=el.attr('aria-label')||el.children('title').first().text()||el.children('desc').first().text()
    }else label=el.attr('alt')??el.attr('aria-label')
    label=label?.trim().slice(0,1500)
    if(!label){el.remove();return}
    el.replaceWith($('<span>').text(node.name==='math'?label:' [Image: '+label+'] '))
  })
  root.find('br').replaceWith('\n')
  root.find('a[href]').each((_,node)=>{
    try {
      const href = cleanUrl(new URL($(node).attr('href'),base)).href
      if (!new URL(href).search && href !== base && href.length<250) $(node).append(' ('+href+')')
    } catch {}
  })
  root.find('p,li,dt,dd,blockquote,figcaption,h1,h2,h3,h4,h5,h6,section,tr,div,pre').each((_,node)=>{$(node).before('\n').after('\n')})
  root.find('td,th').append(' | ')
  const content = root.toArray().map(node=>$(node).text()).join('\n\n').replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n\s*\n/g,'\n\n').trim()
  return {content:[title,content].filter(Boolean).join('\n\n'), sparse:content.length<150 && /<script\b/i.test(html)}
}

// Rendering is opt-in for a small set of known public documentation origins.
// Intercept every request. No browser profile, remote CDP, third-party loads or form submission.
export async function render(deps, page, signal, get) {
  const { origin } = new URL(page.url)
  if (!['https://react.dev','https://vuejs.org','https://docs.docker.com','https://www.typescriptlang.org'].includes(origin))
    throw Error('Rendering not enabled for this origin')
  const pw = await deps('playwright-core')
  const browser = await (pw.chromium ?? pw.default.chromium).launch({headless:true,chromiumSandbox:true,timeout:8000})
  const close = () => browser.close().catch(()=>{})
  signal.addEventListener('abort',close,{once:true})
  try {
    signal.throwIfAborted()
    const context = await browser.newContext({serviceWorkers:'block',acceptDownloads:false})
    await context.routeWebSocket('**/*', ws=>ws.close())
    let budget=12, stopped=false
    await context.route('**/*', async route=>{
      const req=route.request()
      if (stopped || req.method()!=='GET' || !['document','script'].includes(req.resourceType()) ||
          new URL(req.url()).origin!==origin || budget--<=0) return route.abort()
      try {
        const doc=req.resourceType()==='document'
        if (doc && req.url()!==page.url) return route.abort()
        const r=doc ? page : await get(req.url(),signal,1_000_000,0)
        if (!doc && !/javascript/i.test(r.type)) return route.abort()
        return await route.fulfill({status:200,contentType:r.type,body:r.bytes,
          headers:{'content-security-policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'"}})
      } catch { stopped=true; await route.abort().catch(()=>{}) }
    })
    const tab=await context.newPage()
    await tab.goto(page.url,{waitUntil:'load',timeout:8500})
    await tab.waitForFunction(()=>document.body.innerText.trim().length>=150,null,{timeout:2000}).catch(()=>{})
    if (stopped || tab.url()!==page.url) throw Error('Rendering stopped')
    return await tab.content()
  } finally {signal.removeEventListener('abort',close);await close()}
}

async function pdfText(deps, bytes, signal, canScan) {
  const {getDocumentProxy}=await deps('unpdf')
  const doc=await getDocumentProxy(new Uint8Array(bytes),{isEvalSupported:false,stopAtErrors:true})
  const pages=[]
  let n=0
  try {
    for (let number=1;number<=Math.min(400,doc.numPages);number++) {
      signal.throwIfAborted()
      const page=await doc.getPage(number)
      const {items}=await page.getTextContent()
      const text=items.map(it=>(it.str ?? '')+(it.hasEOL?'\n':' ')).join('').trim()
      page.cleanup()
      pages.push('[Page '+number+']\n'+text)
      n+=text.length
      if(n>=2_000_000 || (canScan && number===4 && n<25))break
    }
    return {content:pages.join('\n\n'),incomplete:pages.length<doc.numPages}
  } finally {await doc.loadingTask.destroy()}
}

export function createReader(deps, get=request, processor=null, stateDir=null) {
  const documents=new Map()
  const pdfs=new Map()
  const pending=new Map(),blocked=new Map()
  const failures={dns:0,connect:0,tls:0,headers:0,body:0,http:0,other:0}
  const metrics={reads:0,hits:0,merged:0,downloads:0,failed:0,bytes:0,recovered:0}
  const file=stateDir&&join(stateDir,'reader-cooldown.json')
  const hostKey=url=>createHash('sha256').update(new URL(url).hostname.replace(/\.$/,'')).digest('hex')
  if(file){
    try{
      const saved=JSON.parse(readFileSync(file,'utf8'))
      for(const [key,v] of Object.entries(saved)){
        if(blocked.size>=128)break
        if(/^[a-f0-9]{64}$/.test(key)&&Number.isSafeInteger(v?.until)&&v.until>Date.now()&&
           Number.isInteger(v.status)&&v.status>=100&&v.status<=599)
          blocked.set(key,{until:v.until,status:v.status})
      }
    }catch(e){if(e.code!=='ENOENT')metrics.persistError=true}
  }
  function remember(host,error){
    const now=Date.now()
    for(const [key,v] of blocked)if(v.until<=now)blocked.delete(key)
    const until=Math.min(Number.MAX_SAFE_INTEGER,now+Math.max(900000,error.wait||0))
    if(blocked.get(host)?.until>=until)return
    if(blocked.size>=128&&!blocked.has(host))blocked.delete(blocked.keys().next().value)
    blocked.set(host,{status:error.status,until})
    if(!file)return
    const temp=file+'.'+randomUUID()+'.tmp'
    try{
      mkdirSync(stateDir,{recursive:true,mode:0o700})
      writeFileSync(temp,JSON.stringify(Object.fromEntries(blocked)),{flag:'wx',mode:0o600})
      renameSync(temp,file)
      metrics.persistError=false
    }catch{
      metrics.persistError=true
      try{unlinkSync(temp)}catch{}
    }
  }
  const cooling=url=>{
    const denial=blocked.get(hostKey(url))
    if(denial?.until>Date.now())return {status:denial.status,wait:denial.until-Date.now()}
  }
  async function guardedGet(url,signal,limit){
    const denial=cooling(url)
    if(denial)throw Object.assign(Error('Host cooldown'),denial)
    try{return await get(url,signal,limit)}
    catch(e){
      if(!signal?.aborted&&([401,403,429].includes(e.status)||e.wait>0))remember(hostKey(url),e)
      throw e
    }
  }
  async function read({url,offset=0,length=16000,render:allowRender=false,ocr=false,tables=false,page:start}, parent) {
    if (start!==undefined && (!Number.isSafeInteger(start)||start<1)) throw Error('Invalid page')
    if (!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(length)||length<1||length>100000)
      throw Error('Invalid range')
    const target=cleanUrl(url).href
    const key=createHash('sha256').update(JSON.stringify([target,allowRender,ocr,tables,start])).digest('hex')
    const signal=parent?AbortSignal.any([parent,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)
    signal.throwIfAborted()
    for (const [k,v] of documents) if (v.expires<=Date.now()) documents.delete(k)
    for (const [k,v] of pdfs) if (v.expires<=Date.now()) pdfs.delete(k)
    metrics.reads++
    if(documents.has(key))metrics.hits++
    else if(pending.has(key))metrics.merged++
    const item=documents.get(key)??await shared(pending,key,4,signal,async signal=>{
      const denial=cooling(target)
      if(denial)throw Object.assign(Error('Host cooldown'),denial)
      let page
      try{
        page=pdfs.get(target)?.page
        if(!page){
          metrics.downloads++
          page=await guardedGet(target,signal,12_000_000)
          if(page.attempts>1)metrics.recovered++
          metrics.bytes+=page.bytes.length
        }
      }
      catch(e){
        if(signal.aborted)throw e
        metrics.failed++
        failures[e.status?'http':Object.hasOwn(failures,e.phase)?e.phase:'other']++
        throw e
      }
      const processPage=async (image,office)=>{
        if(!processor)throw Error('Local document processor unavailable')
        return processor.call('extract',{bytes:page.bytes.toString('base64'),image,office,page:start??1,force:ocr,tables},signal)
      }
      let result,format
      if(/^https:\/\/api\.openalex\.org\/works\/W\d{1,18}\?/.test(target)&&target.endsWith(abstractFields)){
        if(page.url!==target)throw Error('Abstract URL changed')
        result=indexedAbstract(page)
        format='indexed-abstract'
      } else if (/^application\/pdf\b/i.test(page.type)||page.bytes.subarray(0,5).toString()==='%PDF-') {
        format='pdf'
        if(!pdfs.has(target)){
          if(pdfs.size>=2)pdfs.delete(pdfs.keys().next().value)
          pdfs.set(target,{page,expires:Date.now()+180000})
        }
        if(ocr||tables||start!==undefined)result=await processPage(false)
        else {
          result=await pdfText(deps,page.bytes,signal,!!processor)
          if(processor && result.content.replace(/\[Page \d+\]|\s/g,'').length<25)
            result=await processPage(false)
        }
      } else if(Buffer.isBuffer(page.bytes) && page.bytes.length>=4 && page.bytes.readUInt32LE()===0x04034b50){
        const subtype=page.type.match(/^application\/vnd\.openxmlformats-officedocument\.(wordprocessingml|spreadsheetml|presentationml)\./i)?.[1]?.toLowerCase()
        format=({wordprocessingml:'docx',spreadsheetml:'xlsx',presentationml:'pptx'})[subtype]??
          new URL(page.url).pathname.match(/\.(docx|pptx|xlsx)$/i)?.[1]?.toLowerCase()
        if(!format)throw Error('Unsupported document')
        result=await processPage(false,format)
      } else if (/^image\/(png|jpeg|webp)\b/i.test(page.type)&&ocr) {
        format='image'
        result=await processPage(true)
      } else if (/^(text\/html|application\/xhtml\+xml)\b/i.test(page.type)) {
        if(page.bytes.length>4_000_000)throw Error('HTML too large')
        const {load}=await deps('cheerio')
        format='html'
        result=extract(load,page.text(),page.url)
        if (result.sparse && allowRender===true) {
          result=extract(load,await render(deps,page,signal,get),page.url)
          format='rendered'
        }
      } else if (/^(text\/|application\/(json|xml|rss\+xml|atom\+xml)\b)/i.test(page.type)) {
        result={content:page.text()};format='text'
      } else throw Error('Unsupported document')
      signal.throwIfAborted()
      if(documents.size>=6) documents.delete(documents.keys().next().value)
      const item={...result,format,url:page.url,expires:Date.now()+180000,
        fetchedAt:page.fetchedAt??new Date().toISOString(),digest:createHash('sha256').update(result.content).digest('hex')}
      documents.set(key,item)
      return item
    })
    const content=item.content.slice(offset,offset+length)
    const next=offset+content.length
    return {url:item.url,format:item.format,offset,content,total:item.content.length,nextPage:item.nextPage??null,
      fetchedAt:item.fetchedAt,digest:item.digest,
      nextOffset:next<item.content.length?next:null,incomplete:!!item.incomplete,sparse:!!item.sparse}
  }
  read.cooling=cooling
  read.guardedGet=guardedGet
  read.stats=()=>({...metrics,failures:{...failures},pending:pending.size,hostsCooling:[...blocked.values()].filter(x=>x.until>Date.now()).length})
  return read
}
