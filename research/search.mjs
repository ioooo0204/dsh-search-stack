import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, lookupDocs, makeIndex, rank } from './rank.mjs'
import { cleanUrl,request,shared } from './network.mjs'
import { dashboard } from './dashboard.mjs'
import { abstractUrl } from './reader.mjs'
import { sensitiveQuery } from '../mcp/arxiv-mcp.mjs'

const rich = v => Array.isArray(v) ? v.map(x=>x.value).join('') : String(v ?? '')
const feeds={
  npr:'https://feeds.npr.org/1001/rss.xml',
  cbsworld:'https://www.cbsnews.com/latest/rss/world',
  arstech:'https://feeds.arstechnica.com/arstechnica/index',
  sciencedaily:'https://www.sciencedaily.com/rss/top/science.xml',
  yahoojp:'https://news.yahoo.co.jp/rss/topics/top-picks.xml',
  itmedia:'https://rss.itmedia.co.jp/rss/2.0/news_bursts.xml',
  cnfinance:'https://www.chinanews.com.cn/rss/finance.xml',
  cnsports:'https://www.chinanews.com.cn/rss/sports.xml',
  cndomestic:'https://www.chinanews.com.cn/rss/china.xml',
  cnsociety:'https://www.chinanews.com.cn/rss/society.xml',
  cnworld:'https://www.chinanews.com.cn/rss/world.xml',
  chinanews:'https://www.chinanews.com.cn/rss/scroll-news.xml',
  ithome:'https://www.ithome.com/rss/',
  oschina:'https://www.oschina.net/news/rss',
  people:'https://www.people.com.cn/rss/politics.xml'
}
const feedHosts={npr:'npr.org',arstech:'arstechnica.com',itmedia:'itmedia.co.jp'}
export const platforms = ['github','npm','wikipedia','hn','stackoverflow','pypi','huggingface','crossref','arxiv','openalex','crates','news','europepmc',...Object.keys(feeds)]
export const engines = ['docs','mwmbl','so360','bingcn', ...platforms]
const doi=/^(?:doi:\s*|https?:\/\/doi\.org\/)?(10\.\d{4,9}\/[-._;()/:a-z0-9]+)$/i
const crate=/^cargo\s+(?:add|install)\s+([a-z0-9_-]+)$/i

const newsTopics=[
  ['人工智能','ai','artificial intelligence','人工知能'],['芯片','chip','chips','semiconductor','半导体','半導体'],
  ['航天','spaceflight','nasa'],['气候','climate'],['能源','energy'],['经济','economy'],
  ['地震','earthquake'],['台风','typhoon'],['机器人','robotics','robot'],['选举','election'],
  ['日本','japan'],['中国','china'],['美国','united states'],['欧洲','europe'],['印度','india'],
  ['科技','technology','tech','テクノロジー'],['科学','science'],['体育','sports','スポーツ']
]
const newsWords=/最新消息|今日热点|今天|今日|昨日|昨天|最新|新闻|快讯|资讯|热点|消息|本周|今週|近期|过去24小时|過去24時間|ニュース|\b(?:latest|today|yesterday|recent|news|this week|past 24 hours)\b/gi
const newsSubject=query=>query.replace(/\bhacker news\b/gi,' ').replace(newsWords,' ').replace(/\s+/g,' ').trim()
  .replace(/[?？。!！]+$/g,'').trim().replace(/^(?:(?:on|about|for)\s+|[的の]\s*)|(?:\s*[的の])$/gi,'').trim()
export function feedTerms(query,id) {
  const stripped=newsSubject(query)
    .replace(/国际|全球|世界(?!杯|卫生|银行|经济论坛)|\bworld\b(?!\s+cup)/gi,['cnworld','npr','cbsworld'].includes(id)?' ':'$&')
    .replace(/科技|テクノロジー|\b(?:tech|technology)\b/gi,s=>['ithome','oschina','arstech','itmedia'].includes(id)?' ':s)
    .replace(/^(国内|财经|体育|社会|science)$/i,s=>({cndomestic:'国内',cnfinance:'财经',cnsports:'体育',cnsociety:'社会',sciencedaily:'science'})[id]===s.toLowerCase()?' ':s)
    .trim()
  if(!stripped)return []
  const topic=newsTopics.find(group=>group.includes(stripped.toLowerCase()))
  if(topic)return topic.slice()
  const p=analyze(stripped)
  const terms=new Set([...p.subjects,...p.terms,stripped.toLowerCase()])
  for(const group of newsTopics)if(group.some(t=>terms.has(t)))for(const t of group)terms.add(t)
  return [...terms]
}

export function matchesFeed(text,terms){
  const lower=text.toLowerCase()
  return !terms.length||terms.some(t=>{
    if(!/^[a-z0-9 ]+$/.test(t))return lower.includes(t)
    for(let i=lower.indexOf(t);i>=0;i=lower.indexOf(t,i+t.length)){
      if(!/[a-z0-9]/.test(lower.charAt(i-1)+lower.charAt(i+t.length)))return true
    }
    return false
  })
}

const newsSource=id=>id==='news'||Object.hasOwn(feeds,id)
const feedObservations=new WeakMap()
const day=86400000
function newsWindow(query,time,hours){
  if(hours!==undefined)return {start:time-hours*3600000,span:hours*3600000}
  const date=new Date(time)
  date.setHours(0,0,0,0)
  if(/昨天|昨日|\byesterday\b/i.test(query)){
    const end=+date
    date.setDate(date.getDate()-1)
    return {start:+date,end}
  }
  if(/今日|今天|\btoday\b/i.test(query))return {start:+date}
  if(/本周|今週|\bthis week\b/i.test(query)){
    date.setDate(date.getDate()-(date.getDay()+6)%7)
    return {start:+date}
  }
  const span=/过去24小时|過去24時間|最新|快讯|\b(?:latest|past 24 hours)\b/i.test(query)?day:7*day
  return {start:time-span,span}
}

function newsTime(row){
  const value=row.publishedAt||row.submittedAt
  if(typeof value!=='string')return NaN
  if(/^\d{4}-\d\d-\d\d$/.test(value)){
    const midnight=Date.parse(value+'T00:00:00')
    const utc=Date.parse(value)
    return Number.isFinite(utc)&&new Date(utc).toISOString().startsWith(value)?midnight:NaN
  }
  if(!/\d{4}/.test(value)||!/\d\d:\d\d/.test(value))return NaN
  const iso=value.match(/^(\d{4}-\d\d-\d\d)[T ]/)
  if(iso&&!Number.isFinite(newsTime({publishedAt:iso[1]})))return NaN
  return Date.parse(value)
}

function filterNews(parts,window,time){
  const excluded={old:0,unknown:0,future:0,...(window.end?{newer:0}:{})}
  const observed=[]
  for(const part of parts){
    if(!newsSource(part.id))continue
    const range=feedObservations.get(part.rows)
    if(range)observed.push({source:part.id,...range})
    part.rows=part.rows.filter(row=>{
      const stamp=newsTime(row)
      if(!Number.isFinite(stamp))excluded.unknown++
      else if(stamp>time)excluded.future++
      else if(window.end!==undefined&&stamp>=window.end)excluded.newer++
      else if(stamp<window.start)excluded.old++
      else return true
      return false
    }).sort((a,b)=>newsTime(b)-newsTime(a)).slice(0,12)
    if(!part.rows.length&&part.state==='nonempty')part.state='filtered'
  }
  return {since:new Date(window.start).toISOString(),...(window.end?{before:new Date(window.end).toISOString()}:{}),excluded,
    ...(observed.length?{observed}: {})}
}

export function sources(load, arxiv, get = request) {
  const json = async (url, signal) => JSON.parse((await get(url, signal)).text())
  const text = x => load(String(x ?? '')).text().trim()
  const rss = Object.fromEntries(Object.entries(feeds).map(([id,url])=>{
    const pending=new Map()
    let expires=0,items=[],observed
    async function refresh(signal){
        const response=await get(url,signal)
        const $=load(response.text(),{xml:true})
        const domain=feedHosts[id]??new URL(url).hostname.replace(/^www\./,'')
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
        const times=items.map(newsTime).filter(t=>Number.isFinite(t)&&t<=Date.now())
        observed=times.length?{dated:times.length,oldest:new Date(Math.min(...times)).toISOString(),
          newest:new Date(Math.max(...times)).toISOString()}:{dated:0}
        expires=Date.now()+300000
    }
    return [id,async(p,signal)=>{
      if(Date.now()>=expires)await shared(pending,url,1,signal,refresh)
      const terms=feedTerms(p.raw,id)
      const matches=items.filter(r=>matchesFeed(r.title+' '+r.snippet,terms))
      feedObservations.set(matches,observed)
      return matches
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
      if(p.abstracts){
        const data=await json('https://api.openalex.org/works?'+new URLSearchParams({
          search:p.globalQuery,filter:'is_retracted:false,has_abstract:true',per_page:'12',
          select:'id,title,publication_year,is_retracted'}),signal)
        return data.results.filter(w=>w?.is_retracted===false&&abstractUrl(w.id)).map(w=>({
          url:abstractUrl(w.id),title:w.title,snippet:[w.publication_year,w.id].join(' ')}))
      }
      if(p.openAccess){
        const data=await json('https://api.openalex.org/works?'+new URLSearchParams({
          search:p.globalQuery,filter:'is_retracted:false,is_oa:true',per_page:'16',
          select:'id,title,publication_year,is_retracted,best_oa_location'}),signal)
        const rows=[]
        for(const work of data.results){
          const loc=work.best_oa_location
          if(work.is_retracted!==false||!loc?.is_oa)continue
          for(const link of [loc.pdf_url,loc.landing_page_url]){
            if(!link)continue
            try{
              const u=cleanUrl(link)
              if(u.protocol!=='https:'||/(^|\.)doi\.org\.?$/i.test(u.hostname)||
                [...u.searchParams.keys()].some(k=>! /^(id|type|version|download|format|article)$/i.test(k)))continue
              rows.push({url:u.href,title:work.title,snippet:[work.publication_year,work.id].join(' ')})
              break
            }catch{}
          }
        }
        return rows
      }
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
        const query=newsSubject(p.raw)
      const data=await json('https://hn.algolia.com/api/v1/search_by_date?'+new URLSearchParams({query,tags:'story',hitsPerPage:'12'}),signal)
      return data.hits.map(r=>({url:r.url||'https://news.ycombinator.com/item?id='+r.objectID,title:r.title,submittedAt:r.created_at,snippet:'HN submission '+r.created_at}))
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
  if(/ニュース/.test(p.raw))return /テクノロジー|半導体|人工知能|\b(?:ai|it)\b/i.test(p.raw)?['itmedia','yahoojp']:['yahoojp']
  if(/(?:国际|全球|世界(?!杯|卫生|银行|经济论坛)).*(?:新闻|快讯|资讯|最新消息)/.test(p.raw))return ['cnworld','npr','cbsworld']
  if (/新闻|资讯|最新消息|今日热点|快讯/.test(p.raw)){
    if(/财经|金融|经济|股市/.test(p.raw))return ['cnfinance']
    if(/体育|足球|篮球|世界杯/.test(p.raw))return ['cnsports']
    if(/国内/.test(p.raw))return ['cndomestic']
    if(/社会/.test(p.raw))return ['cnsociety']
    return /开源|科技|软件|互联网|芯片|数码|人工智能|\bAI\b/i.test(p.raw)?['ithome','oschina','chinanews']:['chinanews','ithome']
  }
  if(/\bnews\b/i.test(p.raw)&&!/\b(?:news (?:api|aggregator|feed|app|website|site|reader|rss|dataset|documentation)|fake news|news\.|https?:\/\/)/i.test(p.raw)){
    if(/\bhacker news\b/i.test(p.raw))return ['news']
    if(/\b(?:ai|tech|technology|software|python|chips?|semiconductor|linux|robotics)\b/i.test(p.raw))return ['arstech','news','npr']
    if(/\b(?:science|nasa|spaceflight|climate|energy)\b/i.test(p.raw))return ['sciencedaily','npr','cbsworld']
    return ['npr','cbsworld']
  }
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
  async function search({ query,maxResults=8,engines:requested,noCache=false,newsHours,openAccess=false,abstracts=false }, signal) {
    signal?.throwIfAborted()
    const plan = analyze(query,index)
    if(typeof openAccess!=='boolean'||typeof abstracts!=='boolean'||(openAccess&&abstracts)||
      ((openAccess||abstracts)&&(requested?.length!==1||requested[0]!=='openalex')))
      throw Error('Choose one literature mode with OpenAlex only')
    if(abstracts)plan.abstracts=true
    if(openAccess)plan.openAccess=true
    const auto = choose(plan)
    // Avoid disclosing precise reference lookups when the local index already answers them.
    const local = !requested && auto.includes('docs') ? lookupDocs(plan) : []
    const current=/最新|近期|今天|本周|今年|直近|現在|\b(?:latest|today|current|recent|this week)\b/i.test(plan.raw)
    const ids = requested ?? (!current && local[0]?.relevance >= 12 ? ['docs'] : auto)
    if (!Array.isArray(ids) || !ids.length || ids.length>3 || new Set(ids).size!==ids.length ||
        ids.some(id=>!engines.includes(id) || typeof drivers[id]!=='function')) throw Error('Unsupported engine selection')
    if (!Number.isInteger(maxResults) || maxResults < 1) throw Error('Invalid maximum')
    const hasNews=ids.some(newsSource)
    if(newsHours!==undefined&&(!ids.every(newsSource)||!Number.isInteger(newsHours)||newsHours<1||newsHours>720))
      throw Error('newsHours needs news sources only and an integer from 1 to 720')
    const limit=Math.min(maxResults,20)
    if(ids.some(id=>id!=='docs') && sensitiveQuery(plan.raw))
      throw Error('Possible credential in public search. Remove it or use docs only.')
    const key = hash(JSON.stringify([hasNews?'news-calendar':abstracts?'abstracts':openAccess?'open-access':'source-focus',revision,plan.raw,ids,limit,newsHours]))
    state.requests++
    const hit=!noCache&&state.cache.find(r=>r.key===key && r.expires>now())
    if (hit) { state.hits++; save(); return {...hit.value,cached:true} }
    return shared(pending,noCache?'fresh:'+key:key,8,signal,async signal=>{
      const started=now()
      const parts=await Promise.all(ids.map(id=>attempt(id,plan,signal,local.length>=3)))
      signal?.throwIfAborted()
      const time=now()
      const window=hasNews?newsWindow(plan.raw,time,newsHours):null
      const freshness=hasNews?filterNews(parts,window,time):null
      const onlyNews=ids.every(newsSource)
      // When a story appears in both feeds, prefer the publisher's timestamp over HN submission.
      const batches=parts.map(r=>[r.id,r.rows])
      if(onlyNews)batches.sort(([a],[b])=>Number(a==='news')-Number(b==='news'))
      const result = rank(plan,batches,onlyNews?36:rerank?Math.max(limit,10):limit)
      if(onlyNews)result.sources.sort((a,b)=>newsTime(b)-newsTime(a))
      else if(rerank)await rerank(plan,result.sources,signal)
      if(hasNews)result.newsWindow=freshness
      signal?.throwIfAborted()
      if(result.sources.length>limit){result.truncated=true;result.sources.length=limit}
      const content = parts.map(r=>r.id+'='+r.state).join(', ')
      const failures=parts.filter(r=>!['empty','nonempty','filtered'].includes(r.state)).length
      const outcome=failures===parts.length?'unavailable':failures?'partial':result.sources.length?'ok':
        parts.some(r=>r.rows.length||r.state==='filtered')?'filtered':'empty'
      const elapsedMs=Math.max(0,now()-started)
      state.recent.push({ms:elapsedMs,results:result.sources.length,outcome})
      if(state.recent.length>100)state.recent.shift()
      const value = {...result,provider:'local-research',content,cached:false,outcome,elapsedMs,searchedAt:new Date(now()).toISOString()}
      const ttl=current||hasNews?60000:300000
      if (!noCache&&result.sources.length && parts.every(r=>['nonempty','empty','filtered','cooldown'].includes(r.state))){
        let expires=Math.min(now()+ttl,...parts.filter(r=>r.state==='cooldown').map(r=>state.metrics[r.id].until))
        if(hasNews){
          const midnight=new Date(time)
          midnight.setHours(24,0,0,0)
          expires=Math.min(expires,+midnight)
          if(window.span)for(const row of result.sources)
            if(row.seenIn.some(newsSource))expires=Math.min(expires,newsTime(row)+window.span)
        }
        state.cache.push({key,value,expires})
      }
      save()
      return value
    })
  }
  return {search,stats:()=>({...summary(state,now()),persistError:!!state.persistError})}
}
