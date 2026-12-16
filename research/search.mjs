import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, lookupDocs, makeIndex, rank } from './rank.mjs'
import { request } from './network.mjs'
import { dashboard } from './dashboard.mjs'

const rich = v => Array.isArray(v) ? v.map(x=>x.value).join('') : String(v ?? '')
const feeds={
  chinanews:'https://www.chinanews.com.cn/rss/scroll-news.xml',
  ithome:'https://www.ithome.com/rss/',
  oschina:'https://www.oschina.net/news/rss',
  people:'https://www.people.com.cn/rss/politics.xml'
}
export const platforms = ['github','npm','wikipedia','hn','stackoverflow','pypi','huggingface','crossref','arxiv','openalex','crates','news',...Object.keys(feeds)]
export const engines = ['docs','mwmbl','so360', ...platforms]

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
    async openalex(p,signal){
      const data=await json('https://api.openalex.org/works?'+new URLSearchParams({search:p.globalQuery,per_page:'8',select:'id,doi,title,publication_year'}),signal)
      return data.results.map(r=>({url:r.doi||r.id,title:r.title,snippet:r.publication_year}))
    },
    async crates(p,signal){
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
      const data = await json('https://api.github.com/search/repositories?'+new URLSearchParams({q:p.localQuery.replace(/^github\s+/i,''),per_page:'8'}),signal)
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
  if (/^(?:arxiv:\s*)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(p.raw)) return ['arxiv']
  if (/^(pip install|pypi) [\w.-]+$/i.test(p.raw)) return ['pypi']
  if (/^npm (?:i |install )?[@\w./-]+$/i.test(p.raw)) return ['npm']
  if (/\bgithub\b|开源仓库/i.test(p.raw)) return ['github','mwmbl']
  if (/\b(?:paper|papers|doi)\b|论文|論文/i.test(p.raw)) return ['crossref','arxiv','openalex']
  if (/新闻|资讯|最新消息|今日热点|快讯/.test(p.raw))
    return /开源|科技|软件|互联网|芯片|数码|\bAI\b/i.test(p.raw)?['ithome','oschina','chinanews']:['chinanews','people','ithome']
  if (/^news\s/i.test(p.raw)) return ['news','mwmbl']
  if (/\bhugging\s*face\b/i.test(p.raw)) return ['huggingface','mwmbl']
  if (p.subjects.size || p.rfc || /官方文档|技术手册|\bdocumentation\b/i.test(p.raw)) return ['docs','mwmbl','so360']
  if (p.lang==='zh') return ['mwmbl','so360','chinanews']
  return ['mwmbl','so360']
}
const hash = s => createHash('sha256').update(s).digest('hex')
export function readState(dir) {
  try {
    const data = JSON.parse(readFileSync(join(dir,'state.json'),'utf8'))
    if (data.schema === 1 && Array.isArray(data.cache) && data.metrics && typeof data.metrics === 'object') return data
  } catch {}
  return {schema:1,cache:[],metrics:{},hits:0,requests:0}
}
export function summary(state, now = Date.now()) {
  return { requests:state.requests, cacheHits:state.hits, cached:state.cache.filter(x=>x.expires>now).length,
    engines:Object.entries(state.metrics).filter(([key])=>engines.includes(key)).map(([name,m])=>({
      name, attempts:m.total, nonempty:m.nonempty, empty:m.empty, errors:m.errors, averageMs:Math.round(m.ms/m.total),
      cooldownSeconds:Math.max(0,Math.ceil((m.until-now)/1000)), last:m.last
    })) }
}

export function createSearch({ items=[], drivers, dir, now=Date.now, timeout=4500, revision='',rerank }) {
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
      writeFileSync(join(dir,'dashboard.html'),dashboard(summary(state,now())))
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
  async function search({ query,maxResults=8,engines:requested }, signal) {
    signal?.throwIfAborted()
    const plan = analyze(query,index)
    const auto = choose(plan)
    // Avoid disclosing precise reference lookups when the local index already answers them.
    const local = !requested && auto.includes('docs') ? lookupDocs(plan) : []
    const ids = requested ?? (local[0]?.relevance >= 12 ? ['docs'] : auto)
    if (!Array.isArray(ids) || !ids.length || ids.length>3 || new Set(ids).size!==ids.length ||
        ids.some(id=>!engines.includes(id) || typeof drivers[id]!=='function')) throw Error('Unsupported engine selection')
    if (!Number.isInteger(maxResults) || maxResults < 1) throw Error('Invalid maximum')
    const limit=Math.min(maxResults,20)
    const key = hash(JSON.stringify([revision,plan.raw,ids,limit]))
    state.requests++
    const hit=state.cache.find(r=>r.key===key && r.expires>now())
    if (hit) { state.hits++; save(); return {...hit.value,cached:true} }
    if (pending.has(key)) {
      const result = await pending.get(key)
      signal?.throwIfAborted()
      return result
    }
    if (pending.size>=8) throw Error('Local search queue full')
    const job = Promise.all(ids.map(id=>attempt(id,plan,signal,local.length>=3))).then(async parts=>{
      signal?.throwIfAborted()
      const result = rank(plan,parts.map(r=>[r.id,r.rows]),rerank?Math.max(limit,10):limit)
      if(rerank)await rerank(plan,result.sources,signal)
      signal?.throwIfAborted()
      if(result.sources.length>limit){result.truncated=true;result.sources.length=limit}
      const content = parts.map(r=>r.id+'='+r.state).join(', ')
      const value = {...result,provider:'local-research',content,cached:false}
      if (result.sources.length && parts.every(r=>['nonempty','empty','cooldown'].includes(r.state)))
        state.cache.push({key,value,expires:now()+300000})
      save()
      return value
    }).finally(()=>pending.delete(key))
    pending.set(key,job)
    return job
  }
  return {search,stats:()=>({...summary(state,now()),persistError:!!state.persistError})}
}
