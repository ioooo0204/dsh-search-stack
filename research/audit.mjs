import { writeFileSync,renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname,join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync,existsSync,statSync } from 'node:fs'
import { modelNames } from './models.mjs'

const original = ['plugin.mjs','service.mjs','search.mjs','rank.mjs','reader.mjs','network.mjs','dashboard.mjs','catalog.mjs','deps.mjs','audit.mjs']
export const files = [...original,'worker.mjs','evidence.mjs','models.mjs','vectors.py','local.py','retrieval.py']
const cache=new Map()
export function assetHash(path){
  const st=statSync(path,{bigint:true})
  const key=[st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/')
  if(cache.get(path)?.key!==key){
    cache.set(path,{key,hash:createHash('sha256').update(readFileSync(path)).digest()})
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
export function observe(ctx, root) {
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
  const checks={
    versions:['dsh-web','dsh-tool-web','dsh-web-fetch-http'].every(id=>
      packages.packageOf('@deepseek-ai/'+id,base)?.version===pin.host),
    installation:current===pin.digest && Object.entries(pin.dependencies).every(([name,version])=>
      JSON.parse(readFileSync(join(root,'../node_modules',name,'package.json'),'utf8')).version===version),
    active:['web','tool-web',selected].every(id=>count(id)),
    hostedOff:['web-search-deepseek','web-deepseek-api'].every(id=>count(id,true)),
    optionalOff:['web-search-free','web-fetch-playwright','dsh-failover-search'].every(id=>
      !entries.some(e=>e.options.id===id)||count(id,true)),
    registry:providers.search.map(r=>r.id).join()===selected &&
      providers.fetch.map(r=>r.id).sort().join()===['http',selected].join(),
    search:ctx.web.selectSearchProvider().id===selected && ctx.web.selectSearchProvider('deepseek-official').id===selected,
    fetch:ctx.web.selectFetchProvider().id===selected,
    tools:['multi_search','platform_search','research_read','research_status','arxiv_fetch','arxiv_search','research_compare','research_library'].every(k=>!!ctx.tools.get(k)),
  }
  return {checks,ok:Object.values(checks).every(Boolean),at:Date.now(),digest:current}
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
export function monitor(ctx) {
  const root=dirname(dirname(fileURLToPath(import.meta.url)))
  const path=join(root,'data/runtime.local.json')
  let history=[]
  try {history=JSON.parse(readFileSync(path,'utf8')).history} catch {}
  const report=()=>{
    let result
    try { result=observe(ctx,root) } catch { result={ok:false,at:Date.now()} }
    try {
      history=sampleHealth(history,result)
      writeFileSync(path+'.tmp',JSON.stringify({...result,history}))
      renameSync(path+'.tmp',path)
    } catch {ctx.logger.warn('Local Research: cannot persist runtime checks')}
    if (!result.ok) ctx.logger.warn('Local Research: provider or tool registration needs review')
  }
  const start=setTimeout(report,9000)
  const timer=setInterval(report,300000)
  ctx.effect(()=>()=>{ clearTimeout(start); clearInterval(timer) })
}
