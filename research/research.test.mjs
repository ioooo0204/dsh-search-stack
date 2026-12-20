import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { analyze,lookupDocs,makeIndex,rank } from './rank.mjs'
import { createSearch,choose,sources } from './search.mjs'
import { publicIP,cleanUrl } from './network.mjs'
import { createReader } from './reader.mjs'
import { dashboard } from './dashboard.mjs'
import { migrate } from './install.mjs'

const doc={topic:'python',lang:'zh',url:'https://docs.python.org/zh-cn/3/tutorial/classes.html',
  title:'类与实例',terms:'方法和对象',index:'https://docs.python.org/zh-cn/3/tutorial/index.html'}
const sample={url:'https://example.org/source?utm_campaign=x',title:'Python 对象'}
test('public network validation covers private addresses, credentials and nonstandard ports',()=>{
  for(const ip of ['::1','::ffff:127.0.0.1','169.254.169.254','10.0.0.5','100.64.0.1','fc00::1','2002:7f00::','192.168.1.2','0.0.0.0']) assert.equal(publicIP(ip),false)
  for(const ip of ['8.8.8.8','2606:4700:4700::1111'])assert.equal(publicIP(ip),true)
  for(const url of ['file:///tmp','http://2130706433/','http://a.local','http://name@x.net','https://example.com:1234','https://[::1]/'])assert.throws(()=>cleanUrl(url))
})
test('language, literal searches, aliases, technical terms and domain boundaries',()=>{
  const index=makeIndex([doc,{...doc,url:'https://docs.python.org.invalid/path'}])
  assert.equal(index.get('python').length,1)
  const p=analyze('Python 方法和对象',index)
  assert.equal(p.lang,'zh')
  assert.equal(lookupDocs(p)[0].url,doc.url)
  assert.equal(analyze('使い方').lang,'ja')
  assert.equal(analyze('"how to" site:example.com').globalQuery,'"how to" site:example.com')
  assert.match(analyze('k8s 网络连接').globalQuery,/network/)
  assert.throws(()=>analyze('  '))
  assert.equal(lookupDocs(analyze('RFC 9110',index))[0].url,'https://www.rfc-editor.org/rfc/rfc9110.html')
})
test('ranking merges independent engines and filters invalid and navigation results',()=>{
  const plan=analyze('Python 对象',makeIndex([doc]))
  const {sources}=rank(plan,[['docs',lookupDocs(plan)],['mwmbl',[sample,{url:'file:///a'}]],
    ['so360',[{...sample,url:'https://example.org/source#hash'},{url:'https://fanyi.360.com/'}]]],3)
  assert.equal(sources[0].url,doc.url)
  assert.deepEqual(sources[1].seenIn,['mwmbl','so360'])
  assert.equal(sources.length,2)
})
test('route selection and source restrictions apply to all manual requests',async()=>{
  assert.deepEqual(choose(analyze('pip install flask')),['pypi'])
  assert.deepEqual(choose(analyze('GitHub repo')),['github','mwmbl'])
  assert.deepEqual(choose(analyze('arXiv:1706.03762v1')),['arxiv'])
  assert.deepEqual(choose(analyze('论文检索')),['crossref','arxiv','openalex'])
  const api=createSearch({drivers:{}})
  for(const engines of [[],['__proto__'],['firecrawl'],['bing','bing'],['unknown']])
    await assert.rejects(api.search({query:'x',engines}))
})
test('persisted cache, eviction by TTL, deduplication and aggregate-only dashboard',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'local-research-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let calls=0,now=100
  const make=()=>createSearch({dir,now:()=>now,drivers:{mwmbl:async()=>{calls++;return [sample]}}})
  const a=make(),args={query:'SensitiveTestTerm',engines:['mwmbl']}
  await Promise.all([a.search(args),a.search(args)])
  const b=make()
  assert.equal((await b.search(args)).cached,true)
  assert.equal(calls,1)
  assert.doesNotMatch(readFileSync(join(dir,'state.json'),'utf8'),/SensitiveTestTerm/)
  assert.doesNotMatch(dashboard(b.stats()),/example\.org|SensitiveTestTerm/)
  now+=300001
  await b.search(args)
  assert.equal(calls,2)
})
test('denial, backoff and empty results are distinct and do not trigger replay',async()=>{
  let calls=0,ms=0
  const api=createSearch({now:()=>ms,drivers:{
    so360:async()=>{calls++;throw Object.assign(Error(),{status:429,wait:1800000})},mwmbl:async()=>[],bingcn:async()=>[]}})
  const r=await api.search({query:'query'})
  assert.match(r.content,/empty.*blocked/)
  ms+=910000
  assert.match((await api.search({query:'query'})).content,/cooldown/)
  assert.equal(calls,1)
  ms+=900000
  await api.search({query:'query'})
  assert.equal(calls,2)
})
test('cancellation is not a successful query',async()=>{
  const api=createSearch({drivers:{mwmbl:async()=>[sample]}})
  await assert.rejects(api.search({query:'word',engines:['mwmbl']},AbortSignal.abort()))
})
test('reader resumes locally and refuses unsupported data and invalid ranges',async()=>{
  let n=0
  const read=createReader(null,async url=>{n++;return {url,type:'text/plain',bytes:Buffer.from('abcdef'),text:()=>'abcdef'}})
  const url='https://example.org/'
  const r=await read({url,length:3})
  assert.equal(r.content,'abc')
  assert.equal((await read({url,offset:r.nextOffset})).content,'def')
  assert.equal(n,1)
  await assert.rejects(read({url,length:-1}))
  await assert.rejects(createReader(null,async()=>({type:'image/png',bytes:Buffer.alloc(0)}))({url}))
})
test('keyless drivers build fixed-origin URLs and consume public responses only',async()=>{
  const seen=[]
  const api=sources(null,async()=>'1. Test\n   Abstract URL: https://arxiv.org/abs/1706.03762v1',async url=>{
    seen.push(new URL(url))
    return {text:()=>JSON.stringify([{url:sample.url,title:[{value:'Hello'}]}])}
  })
  assert.equal((await api.mwmbl(analyze('https://example.com/')))[0].title,'Hello')
  assert.equal(seen[0].hostname,'api.mwmbl.org')
  assert.equal((await api.arxiv(analyze('1706.03762v1')))[0].title,'Test')
})
test('migration rejects profiles which are not on the baseline',()=>{
  assert.throws(()=>migrate('[]',JSON.parse),/Unexpected entry/)
})

test('version switch keeps the old release if activation fails', async t=>{
  const { switchRelease }=await import('./update.mjs')
  const { mkdirSync,existsSync }=await import('node:fs')
  const dir=mkdtempSync(join(tmpdir(),'dsh-version-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'local-research'),stage=join(dir,'stage'),backup=join(dir,'previous')
  mkdirSync(root)
  assert.throws(()=>switchRelease(dir,stage,backup))
  assert.ok(existsSync(root))
  mkdirSync(stage)
  switchRelease(dir,stage,backup)
  assert.ok(existsSync(backup) && existsSync(root) && !existsSync(stage))
})

test('research observations require matching content and all nine current checks', async ()=>{
  const {gradeResearch}=await import('../verify/profile.mjs')
  const keys=['versions','installation','active','hostedOff','optionalOff','registry','search','fetch','tools']
  const hash='1'.repeat(64)
  const r={at:1000,checks:Object.fromEntries(keys.map(k=>[k,true])),ok:true,digest:hash}
  assert.equal(gradeResearch(r,hash,1000).status,'ready')
  assert.equal(gradeResearch(r,hash,902000).status,'unverified')
  assert.equal(gradeResearch(r,'2'.repeat(64),1000).status,'rejected')
  assert.equal(gradeResearch({...r,at:1001},hash,1000).status,'rejected')
  r.checks.hostedOff=false
  assert.deepEqual(gradeResearch(r,hash,1000).rejected,['hostedOff','summaryMismatch'])
  delete r.checks.hostedOff
  assert.deepEqual(gradeResearch(r,hash,1000).rejected,['evidenceFormat'])
})

test('reader never turns an HTTP refusal into a rendering retry',async()=>{
  let calls=0
  const read=createReader(()=>assert.fail('no browser'),async()=>{calls++;throw Error('HTTP 403')})
  await assert.rejects(read({url:'https://react.dev/',render:true}),/403/)
  assert.equal(calls,1)
})

test('high-confidence references remain local by default',async()=>{
  const api=createSearch({drivers:{docs:lookupDocs}})
  const result=await api.search({query:'RFC 9110'})
  assert.equal(result.content,'docs=nonempty')
  assert.equal(result.sources[0].url,'https://www.rfc-editor.org/rfc/rfc9110.html')
})
