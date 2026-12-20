import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, lookupDocs, makeIndex, rank } from './rank.mjs'
import { request,shared } from './network.mjs'
import { dashboard } from './dashboard.mjs'

const rich = v => Array.isArray(v) ? v.map(x=>x.value).join('') : String(v ?? '')
const feeds={
  chinanews:'https://www.chinanews.com.cn/rss/scroll-news.xml',
  ithome:'https://www.ithome.com/rss/',
  oschina:'https://www.oschina.net/news/rss',
  people:'https://www.people.com.cn/rss/politics.xml'
}
export const platforms = ['github','npm','wikipedia','hn','stackoverflow','pypi','huggingface','crossref','arxiv','openalex','crates','news','europepmc',...Object.keys(feeds)]
export const engines = ['docs','mwmbl','so360','bingcn', ...platforms]
const doi=/^(?:doi:\s*|https?:\/\/doi\.org\/)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)$/i
const crate=/^cargo\s+(?:add|install)\s+([a-z0-9_-]+)$/i

export function feedTerms(query,id) {
  const stripped=query.replace(/最新消息|今日热点|今天|今日|最新|新闻|快讯|资讯|热点|消息/g,' ')
    .replace(/科技/g,id==='ithome' || id==='oschina'?' ':'科技').trim()
  if(!stripped)return []
  const p=analyze(stripped)
  return [...new Set([...p.subjects,...p.terms,stripped.toLowerCase()])]
}

export function sources(load, arxiv, get = request) {
  const json = async (url, signal) => JSON.parse((await get(url, signal)).text())
  const text = x => load(String(x ?? '')).text().trim()
  const rss = Object.fromEntries(Object.entries(feeds).map(([id,url])=>{
    let expires=0,items=[]
    return [id,async(p,signal)=>{
      if(Date.now()>=expires){
        const response=await get(url,signal)
        const $=load(response.text(),{xml:true})
        const domain=new URL(url).hostname.replace(/^www\./,'')
        items=$('item').slice(0,250).toArray().flatMap(el=>{
          const node=$(el)
          try {
            const target=new URL(node.find('link').text().trim())
            if(target.hostname!==domain&&!target.hostname.endsWith('.'+domain))return []
            return [{url:target.href,title:node.find('title').text().trim(),snippet:text(node.find('description').text()).slice(0,260),
              publishedAt:node.find('pubDate').text().trim().slice(0,60)}]
          }catch{return []}
        })
        if(!items.length)throw Error('No feed items')
        expires=Date.now()+300000
      }
      const terms=feedTerms(p.raw,id)
      return items.filter(r=>!terms.length||terms.some(t=>(r.title+r.snippet).toLowerCase().includes(t))).slice(0,12)
    }]
  }))
  return {
    ...rss,
    docs: lookupDocs,
    async bingcn(p,signal){
      const page=await get('https://cn.bing.com/search?'+new URLSearchParams({q:p.webQuery}),signal)
      const $=load(page.text())
      return $('#b_results .b_algo').slice(0,12).toArray().flatMap(el=>{
        const node=$(el),link=node.find('h2 a[href]').first()
        try{
          const u=new URL(link.attr('href'))
          if(/(^|\.)bing\.com$/i.test(u.hostname))return []
          return [{url:u.href,title:link.text().trim(),snippet:node.find('.b_caption p,p').first().text().trim()}]
        }catch{return []}
      })
    },
    async europepmc(p,signal){
      const query=p.raw.replace(/^(?:pmid|pubmed)[: ]+(\d+)$/i,'EXT_ID:$1 AND SRC:MED')
      const data=await json('https://www.ebi.ac.uk/europepmc/webservices/rest/search?'+new URLSearchParams({query,format:'json',pageSize:'10'}),signal)
      return data.resultList.result.map(r=>({url:'https://europepmc.org/article/'+encodeURIComponent(r.source)+'/'+encodeURIComponent(r.id),
        title:r.title,snippet:[r.journalTitle,r.authorString,r.doi].filter(Boolean).join(' · '),publishedAt:r.firstPublicationDate}))
    },
    async openalex(p,signal){
      const data=await json('https://api.openalex.org/works?'+new URLSearchParams({search:p.globalQuery,per_page:'8',select:'id,doi,title,publication_year'}),signal)
      return data.results.map(r=>({url:r.doi||r.id,title:r.title,snippet:r.publication_year}))
    },
    async crates(p,signal){
      const exact=p.raw.match(crate)?.[1]
      if(exact){
        const {crate:r}=await json('https://crates.io/api/v1/crates/'+exact,signal)
        return [{url:'https://crates.io/crates/'+encodeURIComponent(r.id),title:r.name,snippet:r.description}]
      }
      const data=await json('https://crates.io/api/v1/crates?'+new URLSearchParams({q:p.localQuery,per_page:'8'}),signal)
      return data.crates.map(r=>({url:'https://crates.io/crates/'+encodeURIComponent(r.id),title:r.name,snippet:r.description}))
    },
    async news(p,signal){
      const data=await json('https://hn.algolia.com/api/v1/search_by_date?'+new URLSearchParams({query:p.localQuery.replace(/^(news|最新消息|新闻)\s*/i,''),tags:'story',hitsPerPage:'12'}),signal)
      return data.hits.map(r=>({url:r.url||'https://news.ycombinator.com/item?id='+r.objectID,title:r.title,snippet:r.created_at}))
    },
    async mwmbl(p, signal) {
      const data = await json('https://api.mwmbl.org/api/v1/search/?'+new URLSearchParams({s:p.globalQuery,limit:'12'}),signal)
      return data.slice(0,12).map(r=>({url:r.url, title:rich(r.title),snippet:rich(r.extract)}))
    },
    async so360(p,signal) {
      const body = (await get('https://www.so.com/s?'+new URLSearchParams({q:p.localQuery,ie:'utf-8'}),signal)).text()
      const $ = load(body)
      return $('.res-list').slice(0,15).toArray().map(el => {
        const node = $(el), a = node.find('h3 a').first()
        return { url:node.attr('data-mdurl') || node.find('[data-mdurl]').first().attr('data-mdurl') || a.attr('href'),
          title:a.text(),snippet:node.find('.res-desc,.res-list-summary').first().text() }
      })
    },
    async github(p, signal) {
      const q=p.localQuery.replace(/\bgithub\b|开源仓库|开源项目|代码仓库/gi,' ').trim()
      if(/^[\w-]+\/[\w.-]+$/.test(q)&&!q.includes('..')&&!q.endsWith('/.')){
        const r=await json('https://api.github.com/repos/'+q,signal)
        return [{url:r.html_url,title:r.full_name,snippet:r.description}]
      }
      const data = await json('https://api.github.com/search/repositories?'+new URLSearchParams({q,per_page:'8'}),signal)
      return data.items.map(r=>({url:r.html_url,title:r.full_name,snippet:r.description}))
    },
    async npm(p, signal) {
      const data = await json('https://registry.npmjs.org/-/v1/search?'+new URLSearchParams({text:p.localQuery.replace(/^npm\s+(?:i\s+|install\s+)?/i,''),size:'8'}),signal)
      return data.objects.map(({package:r})=>({url:r.links.npm,title:r.name,snippet:r.description}))
    },
    async pypi(p, signal) {
      const name = p.raw.replace(/^(?:pip install|pypi)\s+/i,'')
      if (!/^[a-z0-9][\w.-]{0,100}$/i.test(name)) throw Error('package name required')
      const {info:r} = await json('https://pypi.org/pypi/'+name+'/json',signal)
      return [{url:r.package_url,title:r.name,snippet:r.summary}]
    },
    async wikipedia(p, signal) {
      const url = 'https://'+p.lang+'.wikipedia.org/w/api.php?'
      const data = await json(url+new URLSearchParams({action:'query',list:'search',srsearch:p.localQuery,format:'json',srlimit:'8'}),signal)
      return data.query.search.map(r=>({url:'https://'+p.lang+'.wikipedia.org/wiki/'+encodeURIComponent(r.title),title:r.title,snippet:text(r.snippet)}))
    },
    async hn(p, signal) {
      const data = await json('https://hn.algolia.com/api/v1/search?'+new URLSearchParams({query:p.localQuery,tags:'story',hitsPerPage:'8'}),signal)
      return data.hits.map(r=>({url:r.url || 'https://news.ycombinator.com/item?id='+r.objectID,title:r.title}))
    },
    async stackoverflow(p, signal) {
      const data = await json('https://api.stackexchange.com/2.3/search/advanced?'+new URLSearchParams({q:p.globalQuery,site:'stackoverflow',sort:'relevance',pagesize:'8'}),signal)
      if (data.backoff || data.quota_remaining === 0) throw Object.assign(Error('backoff'),{status:429,wait:(data.backoff || 86400)*1000})
      return data.items.map(r=>({url:r.link,title:text(r.title)}))
    },
    async huggingface(p, signal) {
      const data = await json('https://huggingface.co/api/models?'+new URLSearchParams({search:p.globalQuery,limit:'8'}),signal)
      return data.map(r=>({url:'https://huggingface.co/'+r.id,title:r.id}))
    },
    async crossref(p, signal) {
      const id=p.raw.match(doi)?.[1]
      if(id){
        const {message:r}=await json('https://api.crossref.org/works/'+encodeURIComponent(id),signal)
        return [{url:'https://doi.org/'+r.DOI,title:r.title?.[0],snippet:r.publisher}]
      }
      const data = await json('https://api.crossref.org/works?'+new URLSearchParams({'query.bibliographic':p.globalQuery,rows:'6',select:'DOI,title,publisher'}),signal)
      return data.message.items.map(r=>({url:'https://doi.org/'+r.DOI,title:r.title?.[0],snippet:r.publisher}))
    },
    async arxiv(p, signal) {
      const id = p.raw.match(/^(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i)?.[1]
      const out = await arxiv(id?'arxiv_fetch':'arxiv_search',id?{id}:{query:p.globalQuery,maxResults:5},signal)
      return [...out.matchAll(/^\d+\. (.+)\n[^]*?Abstract URL: (https:\/\/arxiv\.org\/abs\/\S+)/gm)].map(m=>({url:m[2],title:m[1]}))
    }
  }
}

export function choose(p) {
  if(p.site)return ['bingcn','mwmbl']
  if(doi.test(p.raw))return ['crossref']
  if(crate.test(p.raw))return ['crates']
  if(/^(pmid|pubmed)[: ]+\d+$/i.test(p.raw))return ['europepmc']
  if(/\b(?:pubmed|biomedical)\b|生物医学论文/i.test(p.raw))return ['europepmc','openalex','crossref']
  if(/\bstack\s*overflow\b/i.test(p.raw))return ['stackoverflow','bingcn']
  if(/^(?:github\s+)?(?:开源仓库\s*)?[\w-]+\/[\w.-]+$/i.test(p.raw)&&/github|开源仓库/i.test(p.raw))return ['github']
  if (/^(?:arxiv:\s*)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(p.raw)) return ['arxiv']
  if (/^(pip install|pypi) [\w.-]+$/i.test(p.raw)) return ['pypi']
  if (/^npm (?:i |install )?[@\w./-]+$/i.test(p.raw)) return ['npm']
  if (/\bgithub\b|开源仓库/i.test(p.raw)) return ['github','mwmbl']
  if (/\b(?:paper|papers|doi)\b|论文|論文/i.test(p.raw)) return ['crossref','arxiv','openalex']
  if (/新闻|资讯|最新消息|今日热点|快讯/.test(p.raw))
    return /开源|科技|软件|互联网|芯片|数码|\bAI\b/i.test(p.raw)?['ithome','oschina','chinanews']:['chinanews','people','ithome']
  if (/^news\s/i.test(p.raw)) return ['news','mwmbl']
  if (/\bhugging\s*face\b/i.test(p.raw)) return ['huggingface','mwmbl']
  if (p.subjects.size || p.rfc || /官方文档|技术手册|\bdocumentation\b/i.test(p.raw)) return ['docs','mwmbl','bingcn']
  return ['mwmbl','bingcn','so360']
}
const hash = s => createHash('sha256').update(s).digest('hex')
export function readState(dir) {
  try {
    const data = JSON.parse(readFileSync(join(dir,'state.json'),'utf8'))
    if(data.schema!==1 || !Array.isArray(data.cache)||!data.metrics)throw Error('Invalid state')
    const count=v=>Number.isSafeInteger(v)&&v>=0
    const metrics=Object.fromEntries(Object.entries(data.metrics).filter(([key,m])=>engines.includes(key)&&m&&
      ['total','errors','nonempty','empty','ms','until','streak'].every(k=>count(m[k]))))
    const cache=data.cache.filter(r=>r&&count(r.expires)&&/^[a-f0-9]{64}$/.test(r.key)&&
      Array.isArray(r.value?.sources)&&r.value.sources.every(x=>typeof x?.url==='string'&&typeof x.title==='string'&&Array.isArray(x.seenIn))).slice(-64)
    const recent=Array.isArray(data.recent)?data.recent.filter(r=>count(r?.ms)&&count(r.results)&&
      ['ok','empty','partial','unavailable','filtered'].includes(r.outcome)).slice(-100)
      .map(({ms,results,outcome})=>({ms,results,outcome})):[]
    return {schema:1,metrics,cache,recent,hits:count(data.hits)?data.hits:0,requests:count(data.requests)?data.requests:0}
  } catch {}
  return {schema:1,cache:[],metrics:{},recent:[],hits:0,requests:0}
}
export function summary(state, now = Date.now()) {
  const rows=state.recent??[]
  const times=rows.map(r=>r.ms).sort((a,b)=>a-b)
  const p=f=>times[Math.ceil(f*times.length)-1]??null
  const recent={samples:rows.length,p50:p(.5),p95:p(.95)}
  for(const tag of ['ok','empty','partial','unavailable','filtered'])recent[tag]=rows.filter(r=>r.outcome===tag).length
  return { requests:state.requests, cacheHits:state.hits, cached:state.cache.filter(x=>x.expires>now).length,
    recent,
    engines:Object.entries(state.metrics).filter(([key])=>engines.includes(key)).map(([name,m])=>({
      name, attempts:m.total, nonempty:m.nonempty, empty:m.empty, errors:m.errors, averageMs:Math.round(m.ms/m.total),
      cooldownSeconds:Math.max(0,Math.ceil((m.until-now)/1000)), last:m.last
    })) }
}

export function createSearch({ items=[], drivers, dir, now=Date.now, timeout=4500, revision='',rerank,diagnostics }) {
  const index = makeIndex(items)
  const state = dir ? readState(dir) : readState()
  const pending = new Map()
  function save() {
    state.cache = state.cache.filter(r=>r.expires>now()).slice(-64)
    if (!dir) return
    try {
      mkdirSync(dir,{recursive:true,mode:0o700})
      const tmp = join(dir, randomUUID()+'.tmp')
      writeFileSync(tmp,JSON.stringify(state),{mode:0o600})
      renameSync(tmp,join(dir,'state.json'))
      writeFileSync(join(dir,'dashboard.html'),dashboard({...summary(state,now()),...diagnostics?.()}))
      state.persistError=false
    } catch { state.persistError = true }
  }
  async function attempt(id,p,signal,hasLocal) {
    const m = state.metrics[id] ??= {total:0,errors:0,empty:0,nonempty:0,ms:0,streak:0,until:0}
    const start = now()
    if (m.until>start) return {id,state:'cooldown',rows:[]}
    const timer = AbortSignal.timeout(hasLocal && id!=='docs'?Math.min(2250,timeout):timeout)
    const abort = signal ? AbortSignal.any([signal,timer]) : timer
    try {
      abort.throwIfAborted()
      const rows = await drivers[id](p,abort)
      abort.throwIfAborted()
      if (!Array.isArray(rows)) throw Error('format')
      m.streak=0
      m.last=rows.length ? 'nonempty':'empty'
      m[m.last]++
      return {id,state:m.last,rows}
    } catch(e) {
      if (signal?.aborted) throw signal.reason
      m.errors++
      m.streak++
      const blocked = [401,403,429].includes(e.status)
      m.last=blocked?'blocked':timer.aborted?'timeout':'error'
      if (blocked || e.wait>0 || m.streak>=2) m.until=Math.max(m.until,now()+Math.max(e.wait||0,blocked?900000:Math.min(300000,15000*2**Math.min(m.streak,5))))
      return {id,state:m.last,rows:[]}
    } finally {
      m.total++
      m.ms+=now()-start
    }
  }
  async function search({ query,maxResults=8,engines:requested,noCache=false }, signal) {
    signal?.throwIfAborted()
    const plan = analyze(query,index)
    const auto = choose(plan)
    // Avoid disclosing precise reference lookups when the local index already answers them.
    const local = !requested && auto.includes('docs') ? lookupDocs(plan) : []
    const current=/最新|近期|今天|本周|今年|直近|現在|\b(?:latest|today|current|recent|this week)\b/i.test(plan.raw)
    const ids = requested ?? (!current && local[0]?.relevance >= 12 ? ['docs'] : auto)
    if (!Array.isArray(ids) || !ids.length || ids.length>3 || new Set(ids).size!==ids.length ||
        ids.some(id=>!engines.includes(id) || typeof drivers[id]!=='function')) throw Error('Unsupported engine selection')
    if (!Number.isInteger(maxResults) || maxResults < 1) throw Error('Invalid maximum')
    const limit=Math.min(maxResults,20)
    if(ids.some(id=>id!=='docs') && /(?:\bBearer\s+[\w.-]{12,}|\b(?:password|api[_-]?key|access[_-]?token|secret)\s*[:=]\s*\S+|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}|https?:\/\/[^\s/]+@)/i.test(plan.raw))
      throw Error('Possible credential in public search. Remove it or use docs only.')
    const key = hash(JSON.stringify(['direct-links-parts',revision,plan.raw,ids,limit]))
    state.requests++
    const hit=!noCache&&state.cache.find(r=>r.key===key && r.expires>now())
    if (hit) { state.hits++; save(); return {...hit.value,cached:true} }
    return shared(pending,noCache?'fresh:'+key:key,8,signal,async signal=>{
      const started=now()
      const parts=await Promise.all(ids.map(id=>attempt(id,plan,signal,local.length>=3)))
      signal?.throwIfAborted()
      const result = rank(plan,parts.map(r=>[r.id,r.rows]),rerank?Math.max(limit,10):limit)
      if(rerank)await rerank(plan,result.sources,signal)
      signal?.throwIfAborted()
      if(result.sources.length>limit){result.truncated=true;result.sources.length=limit}
      const content = parts.map(r=>r.id+'='+r.state).join(', ')
      const failures=parts.filter(r=>!['empty','nonempty'].includes(r.state)).length
      const outcome=failures===parts.length?'unavailable':failures?'partial':result.sources.length?'ok':
        parts.some(r=>r.rows.length)?'filtered':'empty'
      const elapsedMs=Math.max(0,now()-started)
      state.recent.push({ms:elapsedMs,results:result.sources.length,outcome})
      if(state.recent.length>100)state.recent.shift()
      const value = {...result,provider:'local-research',content,cached:false,outcome,elapsedMs,searchedAt:new Date(now()).toISOString()}
      const ttl=current||ids.some(id=>id==='news'||Object.hasOwn(feeds,id))?60000:300000
      if (!noCache&&result.sources.length && parts.every(r=>['nonempty','empty','cooldown'].includes(r.state))){
        const expires=Math.min(now()+ttl,...parts.filter(r=>r.state==='cooldown').map(r=>state.metrics[r.id].until))
        state.cache.push({key,value,expires})
      }
      save()
      return value
    })
  }
  return {search,stats:()=>({...summary(state,now()),persistError:!!state.persistError})}
}
