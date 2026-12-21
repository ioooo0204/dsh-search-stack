import { createHash } from 'node:crypto'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { cleanUrl } from './network.mjs'
import { analyze } from './rank.mjs'

function termsOf(query) {
  const plan=analyze(query)
  return [...new Set([...plan.subjects,...plan.terms,...plan.translations])].filter(t=>t.length>1).slice(0,48)
}

// Keep the best result, then let detailed first-party pages compete with host diversity.
export function prioritizePages(candidates,query,diverse=false){
  const plan=analyze(query)
  const concepts=[...new Set([...plan.terms,...plan.translations])].slice(0,32)
  for(const [i,c] of candidates.entries()){
    const {row,u}=c
    const heading=(row.title??'').toLowerCase()
    const summary=(row.snippet??'').toLowerCase()
    const path=u.pathname.replace(/[-_/]/g,' ').toLowerCase()
    const hits=concepts.reduce((score,t)=>score+(heading.includes(t)?3:path.includes(t)?2:summary.includes(t)?1:0),0)
    const preferred=plan.preferredHost&&('.'+u.hostname).endsWith('.'+plan.preferredHost)
    const detail=preferred&&path.trim()&&hits>=3
    c.priority=(i===0?100:Math.min(hits,12)+(detail?6:0)-i*1.3)-(c.existing?(diverse?150:3):0)
  }
  return candidates.sort((a,b)=>b.priority-a.priority)
}

function contains(text,term,before,after){
  if(!/^[a-z0-9][a-z0-9.-]*$/i.test(term))return text.includes(term)
  for(let i=text.indexOf(term);i>=0;i=text.indexOf(term,i+term.length)){
    if(/[a-z0-9]/.test(i?text[i-1]:before))continue
    const end=i+term.length
    if(!/[a-z0-9]/.test(text[end]??after))return true
    if(term.length>=4 && text[end]==='s' && !/[a-z0-9]/.test(text[end+1]??after))return true
  }
  return false
}

// Preserve the exact offset of each passage in the text returned by research_read.
function* windows(text, query) {
  const terms=termsOf(query)
  const quoted=[...query.matchAll(/["“]([^"”]+)["”]/g)].map(m=>m[1].toLowerCase())
  const normalized=text.toLowerCase()
  for(let start=0;start<text.length;start+=180){
    if(start && start%(180*128)===0)yield null
    const excerpt=text.slice(start,start+700)
    const lower=normalized.length===text.length?normalized.slice(start,start+700):excerpt.toLowerCase()
    const before=text.charAt(start-1).toLowerCase(),after=text.charAt(start+700).toLowerCase()
    const matches=terms.filter(t=>contains(lower,t,before,after))
    if(!matches.length)continue
    const compact=lower.replace(/\s+/g,' ')
    const center=lower.slice(100,600)
    const central=matches.filter(t=>center.includes(t)).length
    const repeated=matches.filter(t=>lower.indexOf(t)!==lower.lastIndexOf(t)).length
    const lines=lower.split('\n')
    const prose=lines.filter(l=>l.trim().length>=55).length
    const links=lower.match(/https?:\/\/|\.\.\.+/g)?.length??0
    const score=matches.length*10+central*1.4+repeated*.6+Math.min(4,prose)*.5-
      Math.min(8,links)*.7+quoted.filter(t=>compact.includes(t)).length*10
    yield {offset:start,excerpt,matches,score}
    if(start+700>=text.length)break
  }
}

export function passages(text,query){
  return [...windows(text,query)].filter(Boolean).sort((a,b)=>b.score-a.score || a.offset-b.offset)
}

async function bestPassage(text,query,signal){
  let best
  for(const item of windows(text,query)){
    if(!item){
      await yieldTurn()
      if(signal.aborted)break
    }else if(!best||item.score>best.score)best=item
  }
  return best
}

// Read a single extraction snapshot, never splice a changed document into a citation.
async function snapshot(read,url,signal){
  const first=await read({url,length:100000},signal)
  const parts=[first.content]
  let size=first.content.length,next=first.nextOffset
  while(next!=null && size<2000000 && parts.length<20){
    if(next!==size||!first.digest)throw Object.assign(Error('Invalid continuation'),{reason:'invalid document continuation'})
    const chunk=await read({url,offset:next,length:100000},signal)
    if(chunk.digest!==first.digest||chunk.url!==first.url||chunk.offset!==size||!chunk.content.length)
      throw Object.assign(Error('Document changed'),{reason:'document changed during read'})
    parts.push(chunk.content)
    size+=chunk.content.length
    next=chunk.nextOffset
  }
  return {...first,content:parts.join(''),nextOffset:next}
}

function similar(a,b){
  const shingles=s=>{
    const clean=s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
    const set=new Set()
    for(let i=0;i+18<=clean.length;i++)set.add(clean.slice(i,i+18))
    return set
  }
  if(Math.min(a.length,b.length)<160)return false
  // Preserve variants that differ in reported quantities.
  if((a.match(/\d+(?:\.\d+)?/g)??[]).join()!==(b.match(/\d+(?:\.\d+)?/g)??[]).join())return false
  const left=shingles(a),right=shingles(b)
  let same=0
  for(const s of left)if(right.has(s))same++
  return same>.86*Math.max(left.size,right.size)
}

export function deepResearch(search,read,budget=33500) {
  return async ({query,followUp,urls=[],maxPages=4,diverse,openAccess=false,abstracts=false},parent)=>{
    analyze(query)
    if(typeof openAccess!=='boolean'||(openAccess&&urls?.length))throw Error('Use boolean openAccess without seed URLs')
    if(typeof abstracts!=='boolean'||(abstracts&&(openAccess||urls?.length)))throw Error('Use boolean abstracts alone without seed URLs')
    if(diverse!==undefined&&typeof diverse!=='boolean')throw Error('Expected boolean diverse')
    if(followUp!==undefined)analyze(followUp)
    if(!Number.isInteger(maxPages)||maxPages<1||maxPages>6||!Array.isArray(urls)||urls.length>maxPages)
      throw Error('Expected 1–6 public pages')
    const timeout=AbortSignal.timeout(budget)
    const signal=parent?AbortSignal.any([timeout,parent]):timeout
    const citations=[],failures=[],rounds=[],visited=new Set(),hashes=new Set(),blocked=new Set()
    const snapshots=[]
    async function cite({page,row},q,round,revisit=false){
      if(abstracts&&page.format!=='indexed-abstract')return 'abstract not verified'
      const selected=await bestPassage(page.content,q,signal)
      parent?.throwIfAborted()
      if(timeout.aborted&&!selected)return 'deadline'
      if(!selected)return 'no matching passage'
      const {offset,excerpt,matches}=selected
      const hash=createHash('sha256').update(excerpt.replace(/\s+/g,' ')).digest('hex')
      const prior=citations.find(c=>c.url===page.url && c.offset===offset)
      if(prior&&revisit){
        prior.alsoMatches={round,matches}
        return
      }
      if(hashes.has(hash))return 'duplicate'
      const overlap=citations.find(c=>c.url!==page.url&&similar(excerpt,c.excerpt))
      hashes.add(hash)
      citations.push({id:citations.length+1,round,host:new URL(page.url).hostname,url:page.url,title:row.title,
        ...(openAccess?{discovery:'OpenAlex OA',record:row.snippet}:{}),
        ...(page.format==='indexed-abstract'?{discovery:'OpenAlex indexed abstract',evidenceType:page.format,record:row.snippet}:{}),
        offset,excerpt,matches,readAt:page.fetchedAt??new Date().toISOString(),documentHash:page.digest,
        partial:!!page.incomplete||page.nextOffset!=null||timeout.aborted,hash,rawHash:createHash('sha256').update(excerpt).digest('hex'),
        ...(overlap?{similarTo:overlap.id}:{})})
    }
    const seeds=urls.map(u=>({url:cleanUrl(u).href}))
    const queries=followUp && followUp!==query?[query,followUp]:[query]
    roundsLoop: for(const [i,q] of queries.entries()){
      parent?.throwIfAborted()
      if(timeout.aborted)break
      // A URL-only investigation stays within the explicitly supplied list.
      let results
      try{
        if(seeds.length)results={sources:seeds,content:'provided'}
        else if(visited.size>=maxPages)results={sources:[],content:'reuse'}
        else results=await search({query:q,maxResults:10,...(openAccess||abstracts?{engines:['openalex'],openAccess,abstracts}: {})},signal)
      }
      catch(e){
        parent?.throwIfAborted()
        if(timeout.aborted)break
        if(!citations.length)throw e
        failures.push({round:i+1,reason:'search unavailable'})
        results={sources:[],content:'reuse'}
      }
      rounds.push({query:q,route:results.content})
      let allowance=i===0&&queries.length===2?Math.ceil((seeds.length||maxPages)/2):maxPages-visited.size
      const candidates=[]
      for(const row of results.sources){
        let u
        try{u=cleanUrl(row.url)}catch{continue}
        if(visited.has(u.href)||blocked.has(u.hostname))continue
        const denial=!seeds.length&&read.cooling?.(u.href)
        if(denial){
          blocked.add(u.hostname)
          failures.push({url:u.href,reason:denial.status,cooldown:true})
          continue
        }
        const existing=citations.some(c=>c.host===u.hostname)||candidates.some(c=>c.u.hostname===u.hostname)
        candidates.push({u,row,existing})
      }
      if(seeds.length)candidates.sort((a,b)=>Number(a.existing)-Number(b.existing))
      else prioritizePages(candidates,q,diverse??/交叉验证|多(?:个)?来源|多方核实|多站点|複数の情報源|\b(?:cross[- ]check|independent sources|multiple sources)\b/i.test(q))
      const previous=snapshots.slice()
      while(allowance>0 && visited.size<maxPages){
        parent?.throwIfAborted()
        if(timeout.aborted)break roundsLoop
        const batch=[]
        let reserved=0
        for(const candidate of candidates){
          const {u}=candidate
          if(blocked.has(u.hostname)||visited.has(u.href))continue
          if(allowance<=reserved)break
          if(batch.some(c=>c.u.hostname===u.hostname)){
            // Reserve a slot for a higher-ranked sibling, without parallel same-site requests.
            if(!seeds.length)reserved++
            continue
          }
          batch.push(candidate)
          visited.add(u.href)
          if(--allowance===0||batch.length===3||visited.size===maxPages)break
        }
        if(!batch.length)break
        const results=await Promise.allSettled(batch.map(({u})=>
          snapshot(read,u.href,AbortSignal.any([signal,AbortSignal.timeout(7500)]))))
        parent?.throwIfAborted()
        for(const [j,res] of results.entries()){
          const {u,row}=batch[j]
          if(res.status==='rejected'){
            const e=res.reason
            if([401,403,429].includes(e?.status))blocked.add(u.hostname)
            failures.push({url:u.href,reason:e?.status??e?.reason??'unavailable'})
            continue
          }
          const doc={page:res.value,row}
          snapshots.push(doc)
          const reason=await cite(doc,q,i+1)
          if(reason)failures.push({url:u.href,round:i+1,reason})
          if(seeds.length&&i>0&&!timeout.aborted)await cite(doc,queries[0],1,true)
        }
      }
      if(i>0)for(const doc of previous){
        if(timeout.aborted)break
        await cite(doc,q,i+1,true)
      }
    }
    const common=[]
    for(const a of citations) for(const b of citations){
      if(a.id>=b.id||a.host===b.host||a.similarTo||b.similarTo)continue
      const terms=a.matches.filter(t=>b.matches.includes(t))
      if(terms.length)common.push({citations:[a.id,b.id],terms})
    }
    for(const [i,round] of rounds.entries()){
      round.evidence=citations.filter(c=>c.round===i+1||c.alsoMatches?.round===i+1).map(c=>c.id)
    }
    return {rounds,citations,failures,common,timedOut:timeout.aborted,hosts:new Set(citations.map(c=>c.host)).size,
      note:abstracts?'Indexed abstracts only. Spacing reconstructed from token positions. Verify claims against the original papers.':
        'Matched terms on distinct hosts are not proof of agreement or independence. Verify the passages.'}
  }
}
