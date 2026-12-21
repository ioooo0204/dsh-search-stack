import { existsSync,readFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { createArxivClient } from '../mcp/arxiv-mcp.mjs'
import { createSearch, sources } from './search.mjs'
import { createReader } from './reader.mjs'
import { dependencies } from './deps.mjs'
import { worker } from './worker.mjs'
import { deepResearch } from './evidence.mjs'
import { cleanUrl } from './network.mjs'
import { analyze,lookupDocs } from './rank.mjs'

export async function service({root,profile,catalog=join(root,'catalog.local.json'),python,stateDir=root}) {
  const deps=dependencies(profile)
  const {load}=await deps('cheerio')
  const paper=createArxivClient({timeoutMs:5000})
  const raw=readFileSync(catalog,'utf8')
  const {items,builtAt}=JSON.parse(raw)
  // Positional vector IDs are valid only for the worker's own catalog.
  const processor=worker(root,python)
  const local=join(root,'catalog.local.json')
  const aligned=processor && (resolve(catalog)===resolve(local) || (existsSync(local)&&raw===readFileSync(local,'utf8')))
  const read=createReader(deps,undefined,processor,stateDir)
  const fallbacks={retrieval:0,rerank:0}
  const diagnostics=()=>({builtAt,entries:items.length,reader:read.stats(),fallbacks:{...fallbacks},
    catalogAligned:!!aligned,local:processor?.state()??null})
  const drivers=sources(load,paper,read.guardedGet)
  if(aligned)drivers.docs=async(plan,signal)=>{
    const exact=lookupDocs(plan)
    if(plan.rfc || exact[0]?.relevance>=12)return exact
    try{
      const found=await processor.call('related',{query:plan.raw,topics:[...plan.subjects]},signal,6500)
      const seen=new Set(exact.map(r=>r.url))
      for(const [i,score] of found) {
        const row=items[i]
        if(!row || seen.has(row.url) || score < (plan.subjects.size ? 0.77 : 0.84))continue
        seen.add(row.url)
        exact.push({title:row.title,url:row.url,snippet:row.topic+' · '+row.lang+' · '+row.terms.slice(0,140),
          semantic:true,...(row.linkOnly?{linkOnly:true,snippet:'仅目录链接，正文未验证 · '+row.terms.slice(0,140)}:{}),
          relevance:Math.max(1,(score-.76)*35)})
      }
    } catch { signal?.throwIfAborted();fallbacks.retrieval++ }
    return exact
  }
  async function rerank(plan,rows,signal){
    // Preserve precise local matches. Rerank external results without changing source provenance.
    const eligible=r=>!r.seenIn.includes('docs')&&(!plan.preferredHost||
      !('.'+new URL(r.url).hostname).endsWith('.'+plan.preferredHost))
    const candidates=rows.filter(eligible)
    if(candidates.length<2)return
    try {
      const order=await processor.call('rank',{query:plan.raw,docs:candidates.map(r=>r.title+' '+r.snippet)},signal,6000)
      const sorted=candidates.map((row,i)=>({row,score:i*.35+order.indexOf(i)*.65})).sort((a,b)=>a.score-b.score)
      let pos=0
      for(const [index,row] of rows.entries())if(eligible(row))rows[index]=sorted[pos++].row
    } catch {signal?.throwIfAborted();fallbacks.rerank++}
  }
  const engine=createSearch({items,drivers,dir:stateDir,revision:['official',builtAt,!!aligned,!!processor],timeout:6500,rerank:processor?rerank:null,diagnostics})
  async function library({action,query,url},signal){
    if(!processor)throw Error('Local index unavailable')
    if(action==='status')return processor.call('library',{action},signal)
    if(action==='find')return processor.call('library',{action,query:analyze(query).raw},signal)
    if(!['remember','forget'].includes(action))throw Error('Use status, remember, find or forget')
    const target=cleanUrl(url)
    if(target.search)throw Error('Only canonical public URLs without query parameters can be saved')
    if(action==='forget')return processor.call('library',{action,url:target.href},signal)
    const page=await read({url:target.href,length:100000},signal)
    if(page.sparse || new URL(page.url).search) throw Error('Cannot save an incomplete shell or URL with parameters')
    const content=page.content.replace(/[\uD800-\uDBFF]$/,'')
    const partial=page.incomplete||page.nextOffset!=null||content.length!==page.content.length
    const r=await processor.call('library',{action,url:target.href,title:content.split('\n',1)[0],content,
      partial,digest:page.digest,fetchedAt:page.fetchedAt},signal)
    return r.saved===false?r:{...r,partial,documentHash:page.digest}
  }
  return {...engine,read,paper,library,deep:deepResearch(engine.search,read),close:()=>processor?.stop(),
    stats:()=>({...engine.stats(),...diagnostics()})}
}
