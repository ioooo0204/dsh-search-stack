import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createReader} from './reader.mjs'
import {analyze,rank,makeIndex,lookupDocs} from './rank.mjs'
import {deepResearch} from './evidence.mjs'
import {seeds} from './catalog.mjs'
import {createArxivClient,sensitiveQuery} from '../mcp/arxiv-mcp.mjs'
import {createSearch} from './search.mjs'

test('public search and direct paper tools reject sensitive queries before sending or caching',async()=>{
  let sent=0
  const paper=createArxivClient({fetchImpl:async()=>{sent++}})
  const api=createSearch({drivers:{mwmbl:async()=>{sent++;return []}}})
  for(const query of ['https://example.org/?X-Amz-Signature=example1234','refresh_token%3Dexample123',
    '密钥：example123','"client_secret": "example123"','-----BEGIN PRIVATE KEY-----']){
    await assert.rejects(api.search({query,engines:['mwmbl']}),/credential/)
    await assert.rejects(paper('arxiv_search',{query}),/credential/)
  }
  for(const query of ['how to rotate a password','中文密码学','HTTP basic authentication','API key rotation','attention is all you need'])
    assert.equal(sensitiveQuery(query),false)
  assert.equal(sent,0)
  assert.equal(api.stats().requests,0)
})

test('a precise institutional document can outrank its general directory without excluding other sources',()=>{
  const seed=seeds.find(s=>s.topic==='nasa')
  const plan=analyze('NASA Jupiter polar aurora',makeIndex([{...seed,index:seed.url,title:'nasa',terms:''}]))
  const doc={title:'Jupiter polar aurora',url:'https://science.nasa.gov/jupiter/polar/'}
  const other={title:'Jupiter polar aurora',url:'https://example.com/article'}
  const result=rank(plan,[['docs',lookupDocs(plan)],['bingcn',[doc,other]]],4)
  assert.equal(result.sources[0].url,doc.url)
  assert.ok(result.sources.some(r=>r.url===other.url))
  assert.match(plan.webQuery,/^site:science.nasa.gov /)
  for(const q of ['site:example.org NASA results','NASA "Jupiter"','NASA BIPM study'])
    assert.equal(analyze(q).webQuery,q)
})

test('a matching sibling is reserved before lower-ranked hosts, with serial access to one origin',async()=>{
  const sources=[
    {url:'https://science.nasa.gov/',title:'Home'},
    {url:'https://example.org/',title:'Other'},
    {url:'https://science.nasa.gov/jupiter/',title:'Jupiter polar aurora'}
  ]
  const visited=[]
  let active=false
  const run=deepResearch(async()=>({sources}),async({url})=>{
    assert.ok(!active)
    active=true
    visited.push(url)
    await Promise.resolve()
    active=false
    return {url,content:'Jupiter polar aurora '+url}
  })
  const report=await run({query:'NASA Jupiter polar aurora',maxPages:2})
  assert.deepEqual(visited,[sources[0].url,sources[2].url])
  assert.equal(report.citations.length,2)
})

test('a refusal releases the reserved slot so another host can still answer',async()=>{
  const sources=['https://example.org/a','https://example.org/alpha','https://example.com/b'].map(url=>({url,title:url}))
  const read=createReader(null,async url=>{
    if(url.startsWith('https://example.org'))throw Object.assign(Error(),{status:403})
    return {url,type:'text/plain',bytes:Buffer.from('alpha'),text:()=>'alpha'}
  })
  const result=await deepResearch(async()=>({sources}),read)({query:'alpha',maxPages:2})
  assert.equal(result.citations[0].url,sources[2].url)
  assert.equal(read.stats().downloads,2)
})

test('requests for cross-checks prefer another host even with strong sibling matches',async()=>{
  const sources=['https://example.org/alpha','https://example.org/alpha/beta','https://example.net/beta']
    .map(url=>({url,title:url}))
  const run=deepResearch(async()=>({sources}),async({url})=>({url,content:'alpha beta '+url}))
  assert.equal((await run({query:'alpha beta',diverse:true,maxPages:2})).hosts,2)
  assert.equal((await run({query:'交叉验证 alpha beta',maxPages:2})).hosts,2)
  await assert.rejects(run({query:'alpha',diverse:'true'}),/boolean/)
})

test('reader cooldown survives restart without storing URLs or consuming discovery budget',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reader-delay-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const first=createReader(null,async()=>{throw Object.assign(Error(),{status:429,wait:3600000})},null,dir)
  await assert.rejects(first({url:'https://example.org/secret-link'}))
  const file=join(dir,'reader-cooldown.json')
  const raw=readFileSync(file,'utf8')
  assert.doesNotMatch(raw,/example|secret-link/)
  let calls=0
  const second=createReader(null,async url=>{
    calls++
    return {url,bytes:Buffer.from('test'),text:()=>'test',type:'text/plain'}
  },null,dir)
  await assert.rejects(second({url:'https://example.org./again'}),e=>e.status===429&&e.wait>3500000)
  const run=deepResearch(async()=>({sources:[{url:'https://example.org/again'},{url:'https://other.example.com/'}]}),second)
  const result=await run({query:'test',maxPages:1})
  assert.equal(result.citations[0].host,'other.example.com')
  assert.equal(result.failures[0].cooldown,true)
  assert.equal(calls,1)
  const expired=JSON.parse(raw)
  Object.values(expired)[0].until=Date.now()-1
  writeFileSync(file,JSON.stringify(expired))
  assert.equal(createReader(null,null,null,dir).stats().hostsCooling,0)
})

test('local command names find translated sections without overriding general git queries',()=>{
  const seed=seeds.find(s=>s.topic==='git'&&s.lang==='zh')
  const index=makeIndex(['重置揭密','分支管理','Git 工具'].map((title,i)=>({...seed,url:seed.url+'/section'+i,index:seed.url,title,terms:''})))
  assert.equal(lookupDocs(analyze('如何撤销 git reset',index))[0].title,'重置揭密')
  assert.equal(lookupDocs(analyze('Git 分支管理',index))[0].title,'分支管理')
})
