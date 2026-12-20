import { cleanUrl } from './network.mjs'
import { seeds, collections } from './catalog.mjs'

const topics = new Set(seeds.filter(s=>!s.collection).map(s => s.topic))
const directories=collections.flatMap(([topic,,alias])=>[topic,alias].filter(Boolean).map(name=>({
  topic,pattern:new RegExp(/[a-z]/.test(name)?'\\b'+name.replaceAll(' ','\\s+')+'\\b':name,'iu')
})))
const aliases = { node: 'node.js', nodejs:'node.js', postgres:'postgresql', k8s:'kubernetes', golang:'go',
  'vue.js':'vue', vuejs:'vue', 'react.js':'react', 'csharp':'c#', 'dotnet':'c#', 'typescript':'typescript' }
const bilingual = {
  队列:'queue', 列表:'list', 检索:'search', 索引:'index', 查询:'query', 异步:'async', 线程:'thread',
  函数:'function', 入门:'getting started', 网格:'grid', 缓存:'cache', 配置:'configuration', 选择器:'selector',
  字典:'dictionary', 字符串:'string', 数组:'array', 教程:'tutorial', 请求:'request', 网络:'network',
  连接:'connection', 事务:'transaction', 性能:'performance', 认证:'authentication', 编辑:'edit',
  メソッド:'method', キャッシュ:'cache', ラベル:'labels', セレクター:'selector', 辞書:'dictionary',
  グリッド:'grid', 非同期:'async', ブランチ:'branch', 反復:'loop', データ:'data',
  门票:'admission',票价:'admission',开放时间:'hours',馆藏:'collection',展览:'exhibition',
  科普:'education',统计数据:'data',火星:'mars',月球:'moon',内核:'kernel',
  加速器:'accelerator',图书馆:'library',アクセス:'access',営業時間:'hours'
}
const noise = new Set('how to a an the is in on of and or for with are from what why when where which does do it my please docs documentation official reference guide book'.split(' '))
const words = text => text.toLowerCase().match(/[\p{Script=Latin}0-9]+(?:[._-][\p{Script=Latin}0-9]+)*#?|\p{Script=Han}+|[\p{Script=Katakana}ー]+|[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hangul}\p{Script=Devanagari}\p{M}]+/gu) ?? []
const stem = w => /^[a-z]{5,}s$/.test(w) ? w.slice(0,-1) : w
export function analyze(query, index) {
  if (typeof query !== 'string' || !query.trim() || query.length > 500) throw Error('Expected 1–500 characters')
  const raw = query.normalize('NFKC').replace(/\s+/g,' ').trim()
  const lang = /[\p{Script=Katakana}\p{Script=Hiragana}]/u.test(raw) ? 'ja' :
    /\p{Script=Hangul}/u.test(raw)?'ko':/\p{Script=Han}/u.test(raw)?'zh':
    /\p{Script=Greek}/u.test(raw)?'el':'en'
  let remaining=raw
  const institutions=new Set()
  for(const {topic,pattern} of directories){
    if(index?.has(topic)&&pattern.test(raw)){
      institutions.add(topic)
      remaining=remaining.replace(pattern,' ')
    }
  }
  const tokens = words(remaining.replace(/如何|使用|教程|为什么|怎么|什么|官方|日本語|公式|ドキュメント|ガイド|手册|について/g,' '))
  const subjects = new Set(tokens.map(w => aliases[w] ?? w).filter(w => topics.has(w)))
  for(const topic of institutions)subjects.add(topic)
  if (subjects.has('go') && !/\b(?:Go(?:lang)?|golang|go\s+(?:mod|language|spec|语言))/.test(raw)) subjects.delete('go')
  const rfc = raw.match(/\brfc[ -]?([1-9]\d{0,4})\b/i)?.[1]
  const translations = Object.entries(bilingual).filter(([k]) => remaining.includes(k)).map(([,v]) => v)
  const terms = new Set()
  for (const w of tokens) {
    if (noise.has(w) || subjects.has(aliases[w] ?? w) || ['中文','文档','提交的'].includes(w)) continue
    if (/^\p{Script=Han}{3,}$/u.test(w)) {
      if (w.length<=8) terms.add(w)
      for (let i=0; i<w.length-1; i++) terms.add(w.slice(i,i+2))
    } else if (w.length > 1) terms.add(stem(w))
  }
  const compact = raw.replace(/请问|怎么|为什么|如何|有什么区别|官方(?:中文)?(?:文档|手册)|について|公式ドキュメント|するには|[？?]/g,' ').replace(/\s+/g,' ').trim()
  const english = [...new Set([...institutions,...tokens.filter(w => /^[a-z0-9]/.test(w) && !noise.has(w)), ...translations])].slice(0,9)
  const exact = /["“”]|site:|[+]|https?:/i.test(raw)||/[^\x00-\x7f]/.test(raw)&&!['ja','zh'].includes(lang)
  const part=!exact && /data\s*sheet|数据手册|规格书|芯片|参考设计|データシート/i.test(raw)
    ? raw.match(/\b[a-z]{1,8}[-_]?\d{2,}[a-z0-9_-]*\b/i)?.[0] : undefined
  const webQuery=part?part+' '+raw.replace(part,'').trim():raw
  const site=raw.match(/(?:^|\s)site:([a-z0-9.-]+)(?=\s|\/|$)/i)?.[1]?.toLowerCase().replace(/\.$/,'')
  return { raw, lang, subjects, institutions, terms: [...terms], translations, rfc, index,site,part,webQuery,
    localQuery: exact ? raw : compact || raw,
    globalQuery: exact || english.length < 2 ? raw : english.join(' ') }
}

function normalize(raw) {
  try {
    const u = cleanUrl(raw)
    if (/^(?:fanyi\.360\.com|ai\.so\.com|tv\.360kan\.com|www\.so\.com|so\.com|www\.bing\.com)$/i.test(u.hostname)) return
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gclid$|fbclid$)/i.test(k)) u.searchParams.delete(k)
    u.searchParams.sort()
    return u.href
  } catch {}
}
const seedOrigins = new Map(seeds.map(s => [s.url, {...s,origin:new URL(s.url).origin}]))
export function makeIndex(items = []) {
  const index = new Map()
  for (const r of items) {
    const seed=seedOrigins.get(r.index)
    if (!seed || seed.topic!==r.topic || !normalize(r.url) || seed.origin !== new URL(r.url).origin) continue
    if (!index.has(r.topic)) index.set(r.topic, [])
    let path = new URL(r.url).pathname
    try { path = decodeURIComponent(path) } catch {}
    index.get(r.topic).push({ ...r, host:new URL(r.url).hostname, path: path.toLowerCase().replace(/[-_/]/g,' ') })
  }
  return index
}
function scoreText(plan, title, path, snippet) {
  let score = 0
  for (const term of plan.terms) {
    const weight = (plan.weights?.get(term) ?? 1) * (/[.#]/.test(term) ? 3 : term.length >= 5 ? 1.6 : 1)
    score += weight * (title.includes(term) ? 4 : path.includes(term) ? 2 : snippet.includes(term) ? 1 : 0)
  }
  for (const t of plan.translations) if (title.includes(t) || path.includes(t)) score += 1.5
  return score
}

export function lookupDocs(plan) {
  const rows = []
  if (plan.rfc) rows.push({ url:'https://www.rfc-editor.org/rfc/rfc'+plan.rfc+'.html',
    title:'RFC '+plan.rfc, relevance:100, snippet:'RFC Editor · document identifier' })
  for (const topic of plan.subjects) {
    const records = plan.index.get(topic) ?? []
    const weights = new Map()
    for (const t of plan.terms.slice(0,32)) {
      if (!/^[\p{Script=Han}]+$/u.test(t)) continue
      const n = records.filter(r=>r.lang===plan.lang && (r.title.includes(t)||r.terms.includes(t))).length
      weights.set(t,1/Math.sqrt(Math.max(1,n)))
    }
    const weighted = plan.institutions.has(topic)?plan:{...plan,weights}
    for (const r of records) {
      if (topic==='git' && !r.path.includes(' '+r.lang+' ')) continue
      const title = r.title.toLowerCase()
      const score = scoreText(weighted, title, r.path, r.terms.toLowerCase()) +
        (plan.terms.some(t=>/^[\p{Script=Han}]+$/u.test(t) && r.terms.includes(t)) ? 3 : 0) +
        (plan.terms.some(t=>title===t || title.endsWith(' '+t)) ? 1 : 0)
      if(plan.institutions.has(topic)){
        const home=r.url===r.index
        const navigational=!plan.terms.length || /官网|ホームページ|\bhome\s?page\b/i.test(plan.raw)
        const matches=plan.terms.filter(t=>title.includes(t))
        const label=stem(title)
        const equivalent=plan.terms.includes(label) || plan.translations.includes(label)
        const visitor=/利用|来館|参观|入馆|入場|入館/.test(plan.raw)&&/来館案内|利用案内|参观指南|admission|visitor information/i.test(title)
        const specific=plan.terms.some(t=>t.length>=3 && title.includes(t))
        if(!home && !visitor && !equivalent && ((!matches.length && !plan.translations.some(t=>title.includes(t)) && score<2) ||
          (!specific && plan.terms.length>2 && matches.length<2)))continue
        // One entry point is useful when no child matches. Keep discovery enabled for topical queries.
        const relevance=home?(navigational?18:3):equivalent?11:visitor?9:Math.min(10,score+2)
        const section=/\/(?:news|blog|events?)[/-]/i.test(r.url)&&!/新闻|资讯|活动|\b(?:news|blog|events?)\b/i.test(plan.raw)
        rows.push({title:r.title,url:r.url,relevance:section?relevance-2:relevance,snippet:topic+' · '+r.lang+' · '+(r.terms.trim().slice(0,155)||r.title)})
        continue
      }
      if (score < 1 || (r.lang !== plan.lang && r.lang !== 'en')) continue
      rows.push({ title:r.title, url:r.url, relevance:score + (r.lang === plan.lang ? 5 : 0),
        snippet: topic + ' · ' + r.lang + ' · ' + (r.terms.trim().slice(0,155) || r.title) })
    }
  }
  return rows.sort((a,b) => b.relevance-a.relevance || a.url.length-b.url.length).slice(0,12)
}

export function rank(plan, batches, limit) {
  const unique = new Map()
  for (const [engine, results] of batches) {
    for (const [position, row] of results.entries()) {
      const url = normalize(row.url)
      if (!url) continue
      const key = url.replace(/^https?:\/\//,'').replace(/\/$/,'').replace(/^doc\.rust-lang\.org\/stable\//,'doc.rust-lang.org/')
      const seen = unique.get(key)
      if (seen) {
        if (!seen.seenIn.includes(engine)) { seen.seenIn.push(engine); seen.score += 4 }
        continue
      }
      const title = String(row.title || url).replace(/\s+/g,' ').slice(0,190)
      const snippet = String(row.snippet ?? '').replace(/\s+/g,' ').slice(0,420)
      const relevance = scoreText(plan,title.toLowerCase(),url.toLowerCase(),snippet.toLowerCase())
      const isDoc = engine === 'docs'
      const host = new URL(url).hostname
      if(plan.site && host!==plan.site && !host.endsWith('.'+plan.site))continue
      const searchable=(title+' '+snippet+' '+url).toLowerCase()
      if(plan.part && !searchable.includes(plan.part.toLowerCase()))continue
      if(row.semantic && !plan.subjects.size && plan.terms.length>=2 &&
        !plan.terms.some(t=>searchable.includes(t))&&!plan.translations.some(t=>searchable.includes(t)))continue
      const official = [...plan.subjects].some(topic => plan.index.get(topic)?.some(r => r.host === host))
      if (!isDoc && !official && !relevance && plan.terms.length >= 2 && !plan.subjects.size &&
          ['mwmbl','so360','bingcn'].includes(engine)) continue
      const score = isDoc && !row.semantic ? 20 + row.relevance :
        Math.min(15,relevance) + (official ? 9 : 0) + 5/(position+1) + (row.semantic?row.relevance:0)
      unique.set(key,{url,title,snippet,score,seenIn:[engine],host,...(row.publishedAt?{publishedAt:row.publishedAt}:{})})
    }
  }
  const pool = [...unique.values()]
  const picked = [], counts = new Map()
  // Multiple pages from the same manual are expected for an explicit first-party lookup.
  const firstParty=/官方|官网|公式(?:サイト|ドキュメント)|\bofficial\b/i.test(plan.raw)
  const value = r => r.score - (firstParty && r.seenIn.includes('docs')?2:6)*(counts.get(r.host) ?? 0)
  while (pool.length && picked.length < limit) {
    pool.sort((a,b) => value(b)-value(a))
    const {score,host,...row} = pool.shift()
    counts.set(host,(counts.get(host) ?? 0)+1)
    picked.push(row)
  }
  return {sources:picked, truncated:pool.length>0}
}
