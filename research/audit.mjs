import { writeFileSync,renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname,join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync,existsSync,statSync,openSync,readSync,closeSync,fstatSync } from 'node:fs'
import { modelNames } from './models.mjs'

const original = ['plugin.mjs','service.mjs','search.mjs','rank.mjs','reader.mjs','network.mjs','dashboard.mjs','catalog.mjs','deps.mjs','audit.mjs']
export const files = [...original,'worker.mjs','evidence.mjs','models.mjs','vectors.py','local.py','retrieval.py']
const cache=new Map()
const identity=st=>[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/')
let scratch
export function assetHash(path){
  const key=identity(statSync(path,{bigint:true}))
  if(cache.get(path)?.key!==key){
    const hash=createHash('sha256')
    scratch??=Buffer.allocUnsafe(512*1024)
    const fd=openSync(path,'r')
    try{
      let n
      while((n=readSync(fd,scratch,0,scratch.length,null))>0)hash.update(scratch.subarray(0,n))
      if(identity(fstatSync(fd,{bigint:true}))!==key||identity(statSync(path,{bigint:true}))!==key)
        throw Error('Asset changed during verification')
    }finally{closeSync(fd)}
    cache.set(path,{key,hash:hash.digest()})
  }
  return cache.get(path).hash
}
export function digest(root) {
  const hash = createHash('sha256')
  const list=existsSync(join(root,'research/worker.mjs'))?files:original
  const assets=existsSync(join(root,'data/vectors.npz')) ? ['data/vectors.npz',...modelNames.map(f=>'data/models/'+f)] : []
  for (const name of [...list.map(f=>'research/'+f),'mcp/arxiv-mcp.mjs','data/catalog.local.json',...assets]) {
    hash.update(name).update(assetHash(join(root,name)))
  }
  return hash.digest('hex')
}
export const validVersion=v=>typeof v==='string' && v.length<=96 &&
  /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)

export function requireInterfaces(ctx){
  const missing=[]
  for(const [obj,methods] of Object.entries({
    web:['registerSearchProvider','registerFetchProvider','listProviders','selectSearchProvider','selectFetchProvider','search','fetch'],
    tools:['register','get'],loader:['entries']
  }))for(const key of methods)if(typeof ctx[obj]?.[key]!=='function')missing.push(obj+'.'+key)
  for(const key of ['effect','get'])if(typeof ctx[key]!=='function')missing.push(key)
  if(missing.length)throw Error('Local Research: missing DSH interfaces: '+missing.join(', '))
}
export function observe(ctx, root) {
  requireInterfaces(ctx)
  const entries=[...ctx.loader.entries()]
  const count=(id,off=false)=>{
    const rows=entries.filter(e=>e.options.id===id)
    return rows.length===1 && rows[0].disabled===off && (off ? rows[0].fiber?.state!==2 : rows[0].fiber?.state===2)
  }
  const providers=ctx.web.listProviders()
  const selected='local-research'
  const pin=JSON.parse(readFileSync(join(root,'data/install.json'),'utf8'))
  const current=digest(root)
  const packages=ctx.get('pluginPackages')
  const base=entries.find(e=>e.options.id==='web')?.parent.tree.ctx.baseUrl
  const versions=['dsh-web','dsh-tool-web','dsh-web-fetch-http'].map(id=>
    packages?.packageOf?.('@deepseek-ai/'+id,base)?.version)
  const search=ctx.web.selectSearchProvider()
  const official=ctx.web.selectSearchProvider('deepseek-official')
  const fetch=ctx.web.selectFetchProvider()
  const checks={
    versions:versions.every(validVersion) && new Set(versions).size===1,
    installation:current===pin.digest && Object.entries(pin.dependencies).every(([name,version])=>
      JSON.parse(readFileSync(join(root,'../node_modules',name,'package.json'),'utf8')).version===version),
    active:['web','tool-web',selected].every(id=>count(id)),
    hostedOff:['web-search-deepseek','web-deepseek-api'].every(id=>count(id,true)),
    optionalOff:['web-search-free','web-fetch-playwright','dsh-failover-search'].every(id=>
      !entries.some(e=>e.options.id===id)||count(id,true)),
    registry:providers.search.map(r=>r.id).join()===selected &&
      providers.fetch.map(r=>r.id).sort().join()===['http',selected].join(),
    search:[search,official].every(p=>p?.id===selected && typeof p.search==='function'),
    fetch:fetch?.id===selected && typeof fetch.fetch==='function',
    tools:['multi_search','platform_search','research_read','research_status','arxiv_fetch','arxiv_search','research_compare','research_library'].every(k=>typeof ctx.tools.get(k)?.execute==='function'),
  }
  return {checks,ok:Object.values(checks).every(Boolean),at:Date.now(),digest:current,
    ...(checks.versions?{host:versions[0]}:{})}
}
export function sampleHealth(history,result) {
  const day=86400000
  const date=Math.floor(result.at/day)
  const rows=(Array.isArray(history)?history:[]).filter(r=>r?.day>date-30 && r.day<=date)
  let today=rows.find(r=>r.day===date)
  if(!today)rows.push(today={day:date,first:result.at,samples:0,failed:0})
  today.last=result.at
  today.samples++
  if(!result.ok)today.failed++
  return rows
}
export async function probe(ctx,result) {
  if(!result.ok)return
  const signal=AbortSignal.timeout(5000)
  const timeout=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  try{
    const tool=ctx.tools.get('research_status')
    const out=await Promise.race([tool.execute({},{signal}),timeout])
    if(!(JSON.parse(out.content).entries>0))throw Error()
  }catch{
    result.ok=result.checks.tools=false
    return
  }
  try{
    const out=await Promise.race([ctx.web.search({query:'RFC 9110',engines:['docs'],maxResults:1,noCache:true},signal),timeout])
    if(out.sources[0]?.url!=='https://www.rfc-editor.org/rfc/rfc9110.html')throw Error()
  }catch{result.ok=result.checks.search=false}
}

export function monitor(ctx) {
  const root=dirname(dirname(fileURLToPath(import.meta.url)))
  const path=join(root,'data/runtime.local.json')
  let history=[]
  let lastNotice,verifiedHost
  try {history=JSON.parse(readFileSync(path,'utf8')).history} catch {}
  const report=async()=>{
    let result
    try {
      result=observe(ctx,root)
      const baseline=JSON.parse(readFileSync(join(root,'data/install.json'),'utf8')).host
      if(result.ok && result.host!==verifiedHost){
        await probe(ctx,result)
        if(result.ok)verifiedHost=result.host
      }
      if(result.host && result.host!==baseline && result.host!==lastNotice){
        ctx.logger.warn('Local Research: DSH web version changed to '+result.host+'; interface checks '+(result.ok?'passed':'failed'))
        lastNotice=result.host
      }
    } catch(e) {
      result={ok:false,at:Date.now()}
      if(e.message?.startsWith('Local Research: missing DSH interfaces:'))ctx.logger.warn(e.message)
    }
    try {
      history=sampleHealth(history,result)
      writeFileSync(path+'.tmp',JSON.stringify({...result,history}))
      renameSync(path+'.tmp',path)
    } catch {ctx.logger.warn('Local Research: cannot persist runtime checks')}
    if (!result.ok) ctx.logger.warn('Local Research: failed checks: '+(result.checks?Object.keys(result.checks).filter(k=>!result.checks[k]).join(', '):'host inspection'))
  }
  const start=setTimeout(report,9000)
  const timer=setInterval(report,300000)
  ctx.effect(()=>()=>{ clearTimeout(start); clearInterval(timer) })
}
