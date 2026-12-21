import test from 'node:test'
import assert from 'node:assert/strict'
import {createSearch,choose,feedTerms,matchesFeed,sources} from './search.mjs'
import {analyze} from './rank.mjs'

const hour=3600000
const instant=new Date(2026,10,4,12,0,0).getTime()

test('news routing recognizes suffixes, languages, and dedicated feeds',()=>{
  const route=q=>choose(analyze(q))
  assert.deepEqual(route('climate news today'),['sciencedaily','npr','cbsworld'])
  assert.deepEqual(route('world news'),['npr','cbsworld'])
  assert.deepEqual(route('今日のニュース'),['yahoojp'])
  assert.deepEqual(route('半導体の最新ニュース'),['itmedia','yahoojp'])
  assert.deepEqual(route('今日财经新闻'),['cnfinance'])
  assert.deepEqual(route('体育新闻'),['cnsports'])
  assert.deepEqual(route('今日国内新闻'),['cndomestic'])
  assert.deepEqual(route('社会新闻'),['cnsociety'])
  assert.ok(!route('fake news dataset').includes('npr'))
  assert.ok(!route('news API documentation').includes('npr'))
  assert.ok(!route('site:example.org world news').includes('cbsworld'))
  assert.ok(matchesFeed('AI model',feedTerms('今天的人工智能新闻','ithome')))
  assert.ok(!matchesFeed('人工养殖',feedTerms('今天的人工智能新闻','ithome')))
  assert.ok(matchesFeed('半导体',feedTerms('半導体の最新ニュース？','itmedia')))
  for(const [query,id] of [['今日のニュース','yahoojp'],['tech news','arstech'],['science news','sciencedaily'],['昨天的新闻','chinanews']])
    assert.deepEqual(feedTerms(query,id),[])
})

test('yesterday uses local midnight boundaries and honors explicit hour overrides',async()=>{
  let now=instant
  const midnight=new Date(2026,10,4).getTime(),previous=new Date(2026,10,3).getTime()
  const api=createSearch({now:()=>now,drivers:{npr:async()=>[
    row('early',previous-1),row('start',previous),row('end',midnight-1),row('today',midnight),row('recent',instant-1000)
  ]}})
  for(const query of ['昨天的新闻','昨日のニュース','yesterday news']){
    const {sources,newsWindow}=await api.search({query,engines:['npr']})
    assert.deepEqual(sources.map(r=>r.title),['end','start'])
    assert.equal(Date.parse(newsWindow.before),midnight)
    assert.equal(newsWindow.excluded.newer,2)
    const last=await api.search({query,engines:['npr'],newsHours:1})
    assert.deepEqual(last.sources.map(r=>r.title),['recent'])
  }
  now=new Date(2026,10,5).getTime()
  assert.deepEqual((await api.search({query:'yesterday news',engines:['npr']})).sources.map(r=>r.title),['recent','today'])
})

test('use publication date for an overlapping HN story and discard impossible dates',async()=>{
  const story=row('shared',instant-hour)
  const api=createSearch({now:()=>instant,drivers:{
    news:async()=>[{url:story.url,title:'recent submission',submittedAt:new Date(instant).toISOString()}],
    npr:async()=>[story,row('invalid','2026-02-31T12:00:00Z')]
  }})
  const out=await api.search({query:'news',engines:['news','npr']})
  assert.equal(out.sources.length,1)
  assert.equal(out.sources[0].publishedAt,story.publishedAt)
  assert.equal(out.newsWindow.excluded.unknown,1)
  assert.deepEqual(out.sources[0].seenIn,['npr','news'])
})
const row=(id,time)=>({url:'https://example.org/'+id,title:id,publishedAt:typeof time==='number'?new Date(time).toISOString():time})

test('filtered, future and missing timestamps stay distinct from empty or failed feeds',async()=>{
  const api=createSearch({now:()=>instant,drivers:{people:async()=>[
    row('old',instant-8*24*hour),row('unknown',''),row('malformed','2026-02-31'),row('future',instant+1)
  ]}})
  const out=await api.search({query:'新闻',engines:['people']})
  assert.equal(out.outcome,'filtered')
  assert.deepEqual(out.newsWindow.excluded,{old:1,unknown:2,future:1})
  assert.deepEqual(out.sources,[])
})

test('calendar day and Monday windows, rolling latest and explicit hours have separate cache lifetimes',async()=>{
  let time=new Date(2026,10,4,23,59,55).getTime()
  const rows=[row('tonight',time),row('yesterday',time-24*hour),row('sunday',time-3*24*hour)]
  const api=createSearch({now:()=>time,drivers:{people:async()=>rows}})
  const ask=(query,newsHours)=>api.search({query,engines:['people'],newsHours})
  assert.equal((await ask('今日新闻')).sources.length,1)
  assert.equal((await ask('本周新闻')).sources.length,2)
  assert.equal((await ask('最新消息')).sources.length,2)
  assert.equal((await ask('今日新闻',96)).sources.length,3)
  assert.ok((await ask('今日新闻')).cached)
  time+=10000
  assert.equal((await ask('今日新闻')).sources.length,0)
  assert.equal((await ask('最新消息')).sources.length,1)
})

test('rolling cache expires as the oldest item drops out',async()=>{
  let time=instant
  const old=row('old',instant-hour+2000)
  const api=createSearch({now:()=>time,drivers:{people:async()=>[old]}})
  const ask=()=>api.search({query:'新闻',engines:['people'],newsHours:1})
  assert.equal((await ask()).sources.length,1)
  time+=3000
  assert.equal((await ask()).outcome,'filtered')
})

test('news sorts before limiting and preserves HN submission provenance',async()=>{
  const api=createSearch({now:()=>instant,drivers:{
    news:async()=>[{url:'https://example.org/hn',title:'hn',submittedAt:new Date(instant).toISOString()}],
    npr:async()=>[...Array.from({length:15},(_,i)=>row('stale'+i,instant-8*24*hour)),row('fresh',instant-1000)]
  },rerank:()=>assert.fail('chronology must survive reranking')})
  const out=await api.search({query:'news',engines:['npr','news'],maxResults:2})
  assert.deepEqual(out.sources.map(r=>r.title),['hn','fresh'])
  assert.ok(out.sources[0].submittedAt)
  assert.equal(out.sources[0].publishedAt,undefined)
  assert.equal(out.newsWindow.excluded.old,15)
})

test('invalid time filters fail before disclosure',async()=>{
  let calls=0
  const api=createSearch({drivers:{people:async()=>{calls++},bingcn:async()=>{calls++}}})
  for(const newsHours of [0,721,1.5,'12'])await assert.rejects(api.search({query:'test',engines:['people'],newsHours}),/newsHours/)
  await assert.rejects(api.search({query:'test',engines:['bingcn'],newsHours:1}),/newsHours/)
  assert.equal(calls,0)
})

test('multilingual news matches whole English words including short acronyms',()=>{
  assert.deepEqual(choose(analyze('国际气候新闻')),['cnworld','npr','cbsworld'])
  assert.ok(matchesFeed('Climate report',feedTerms('国际气候新闻','npr')))
  assert.ok(matchesFeed('人工智能行业',feedTerms('news AI','cnworld')))
  assert.ok(matchesFeed('AI模型',feedTerms('AI 新闻','ithome')))
  assert.ok(!matchesFeed('air travel in Spain',feedTerms('AI 新闻','ithome')))
  assert.ok(!matchesFeed('election',feedTerms('国际气候新闻','npr')))
})

test('distinct feed searches share one cold download, enforce source host and filter locally',async()=>{
  let requests=0
  const date=new Date(Date.now()-60000).toISOString()
  const rows=['https://www.npr.org/a','https://npr.org.example.com/a'].map(url=>({link:url,title:'Climate',pubDate:date}))
  const load=(s,options)=>options?.xml
    ?node=>node==='item'?{slice:()=>({toArray:()=>rows})}:{find:k=>({text:()=>node[k]??''})}
    :{text:()=>s}
  const drivers=sources(load,null,async()=>{requests++;return {text:()=>''}})
  const [a,b]=await Promise.all(['国际气候新闻','国际地震新闻'].map(q=>drivers.npr(analyze(q))))
  assert.equal(requests,1)
  assert.deepEqual(a.map(r=>r.url),['https://www.npr.org/a'])
  assert.equal(b.length,0)
  const empty=await createSearch({drivers}).search({query:'国际地震新闻',engines:['npr']})
  assert.equal(empty.outcome,'empty')
  assert.deepEqual(empty.newsWindow.observed,[{source:'npr',dated:1,oldest:date,newest:date}])
  assert.equal(requests,1)
})
