import { createHash } from 'node:crypto'
import { cleanUrl } from './network.mjs'
import { analyze } from './rank.mjs'

function termsOf(query) {
  const plan=analyze(query)
  return [...new Set([...plan.subjects,...plan.terms,...plan.translations])].filter(t=>t.length>1)
}

// Preserve the exact offset of each passage in the text returned by research_read.
export function passages(text, query) {
  const terms=termsOf(query)
  const choices=[]
  for(let start=0;start<text.length;start+=480){
    const excerpt=text.slice(start,start+600)
    const lower=excerpt.toLowerCase()
    const matches=terms.filter(t=>lower.includes(t))
    if(matches.length) choices.push({offset:start,excerpt,matches})
  }
  return choices.sort((a,b)=>b.matches.length-a.matches.length || a.offset-b.offset)
}

export function deepResearch(search,read,budget=33500) {
  return async ({query,followUp,urls=[],maxPages=4},parent)=>{
    analyze(query)
    if(followUp!==undefined)analyze(followUp)
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>6||!Array.isArray(urls)||urls.length>maxPages)
      throw Error('Expected 1–6 public pages')
    const timeout=AbortSignal.timeout(budget)
    const signal=parent?AbortSignal.any([timeout,parent]):timeout
    const citations=[],failures=[],rounds=[],visited=new Set(),hashes=new Set(),blocked=new Set()
    const seeds=urls.map(u=>({url:cleanUrl(u).href}))
    const queries=followUp && followUp!==query?[query,followUp]:[query]
    roundsLoop: for(const [i,q] of queries.entries()){
      parent?.throwIfAborted()
      if(timeout.aborted)break
      // A URL-only investigation stays within the explicitly supplied list.
      let results
      try{results=seeds.length?{sources:seeds,content:'provided'}:await search({query:q,maxResults:10},signal)}
      catch(e){
        parent?.throwIfAborted()
        if(timeout.aborted)break
        if(!citations.length)throw e
        failures.push({round:i+1,reason:'search unavailable'})
        break
      }
      rounds.push({query:q,route:results.content})
      let allowance=i===0&&queries.length===2?Math.ceil(maxPages/2):maxPages-visited.size
      const candidates=[]
      for(const row of results.sources){
        let u
        try{u=cleanUrl(row.url)}catch{continue}
        if(visited.has(u.href)||blocked.has(u.hostname))continue
        const existing=citations.some(c=>c.host===u.hostname)||candidates.some(c=>c.u.hostname===u.hostname)
        candidates.push({u,row,existing})
      }
      for(const {u,row} of candidates.sort((a,b)=>Number(a.existing)-Number(b.existing))){
        if(allowance<=0||visited.size>=maxPages)break
        if(blocked.has(u.hostname)||visited.has(u.href))continue
        parent?.throwIfAborted()
        if(timeout.aborted)break roundsLoop
        visited.add(u.href)
        allowance--
        try{
          const page=await read({url:u.href,length:100000},AbortSignal.any([signal,AbortSignal.timeout(6000)]))
          const excerpt=passages(page.content,q)[0]
          if(!excerpt){failures.push({url:u.href,reason:'no matching passage'});continue}
          const hash=createHash('sha256').update(excerpt.excerpt.replace(/\s+/g,' ')).digest('hex')
          if(hashes.has(hash)){failures.push({url:u.href,reason:'duplicate'});continue}
          hashes.add(hash)
          citations.push({id:citations.length+1,round:i+1,host:new URL(page.url).hostname,url:page.url,title:row.title,
            ...excerpt,readAt:page.fetchedAt??new Date().toISOString(),documentHash:page.digest,
            partial:page.incomplete||page.nextOffset!=null,hash})
        }catch(e){
          parent?.throwIfAborted()
          if(timeout.aborted)break roundsLoop
          if([401,403,429].includes(e.status))blocked.add(u.hostname)
          failures.push({url:u.href,reason:e.status??'unavailable'})
        }
      }
    }
    const common=[]
    for(const a of citations) for(const b of citations){
      if(a.id>=b.id||a.host===b.host)continue
      const terms=a.matches.filter(t=>b.matches.includes(t))
      if(terms.length)common.push({citations:[a.id,b.id],terms})
    }
    return {rounds,citations,failures,common,timedOut:timeout.aborted,hosts:new Set(citations.map(c=>c.host)).size,
      note:'Matched terms on distinct hosts are not proof of agreement or independence. Verify the passages.'}
  }
}
