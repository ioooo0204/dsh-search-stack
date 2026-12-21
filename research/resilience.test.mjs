import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {gzipSync,deflateSync,brotliCompressSync} from 'node:zlib'
import {decodeText,readBody,shared} from './network.mjs'
import {createReader} from './reader.mjs'
import {analyze,rank} from './rank.mjs'
import {createSearch,choose,sources} from './search.mjs'
import {setTimeout as delay} from 'node:timers/promises'
import {deepResearch} from './evidence.mjs'
import {dashboard} from './dashboard.mjs'
test('rolling health distinguishes source outages, partial results, empty and filtered responses',async()=>{
  let now=1000
  const api=createSearch({now:()=>now,drivers:{
    so360:async()=>{throw Object.assign(Error('private details'),{status:429})},
    mwmbl:async()=>{now+=10;return []},
    bingcn:async()=>[{title:'private details',url:'https://example.org/'}]
  }})
  const ask=(...engines)=>api.search({query:'sample',engines,noCache:true})
  assert.equal((await ask('so360')).outcome,'unavailable')
  assert.equal((await ask('so360','bingcn')).outcome,'partial')
  assert.equal((await api.search({query:'site:example.com example',engines:['bingcn']})).outcome,'filtered')
  for(let i=0;i<101;i++)await ask('mwmbl')
  assert.deepEqual(api.stats().recent,{samples:100,p50:10,p95:10,ok:0,empty:100,partial:0,unavailable:0,filtered:0})
  const page=dashboard({...api.stats(),reader:{},local:{lastError:'private details'}})
  assert.match(page,/P95/)
  assert.doesNotMatch(page,/private details|example.org/)
})
import {preserveData,stageRestore} from './update.mjs'
import {digest,files} from './audit.mjs'
import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('rollback keeps newer library, skips stale certification and refuses open journals',t=>{
  const root=mkdtempSync(join(tmpdir(),'research-recovery-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const old=join(root,'old'),stage=join(root,'stage')
  for(const d of ['research','data','mcp'])mkdirSync(join(old,d),{recursive:true})
  mkdirSync(join(root,'data'))
  for(const f of [...files.map(n=>'research/'+n),'mcp/arxiv-mcp.mjs','data/catalog.local.json'])
    writeFileSync(join(old,f),'test')
  writeFileSync(join(old,'data/install.json'),JSON.stringify({digest:digest(old)}))
  writeFileSync(join(old,'data/reading.sqlite'),'obsolete')
  writeFileSync(join(root,'data/reading.sqlite'),'current')
  writeFileSync(join(root,'data/reader-cooldown.json'),'{}')
  writeFileSync(join(root,'data/runtime.local.json'),JSON.stringify({ok:true,history:[]}))
  stageRestore(root,old,stage)
  assert.equal(readFileSync(join(stage,'data/reading.sqlite'),'utf8'),'current')
  assert.equal(readFileSync(join(stage,'data/reader-cooldown.json'),'utf8'),'{}')
  assert.equal(readFileSync(join(old,'data/reading.sqlite'),'utf8'),'obsolete')
  assert.deepEqual(JSON.parse(readFileSync(join(stage,'data/runtime.local.json'))),{history:[]})
  writeFileSync(join(root,'data/reading.sqlite-wal'),'pending')
  assert.throws(()=>preserveData(root,stage),/SQLite/)
})

test('a deadline preserves earlier evidence but caller cancellation propagates',async()=>{
  const urls=['https://example.org/a','https://example.net/b']
  const compare=deepResearch(null,async({url},signal)=>{
    if(url===urls[1])await delay(1000,null,{signal})
    return {url,content:'alpha'}
  },25)
  const result=await compare({query:'alpha',urls})
  assert.equal(result.timedOut,true)
  assert.equal(result.citations.length,1)
  await assert.rejects(compare({query:'alpha',urls},AbortSignal.abort()),{name:'AbortError'})
})
test('cache opt-out neither reuses nor replaces persisted results',async()=>{
  let n=0
  const api=createSearch({drivers:{mwmbl:async()=>[{url:'https://example.com/',title:String(++n)}]}})
  const args={query:'alpha',engines:['mwmbl']}
  await api.search(args)
  assert.equal((await api.search({...args,noCache:true})).sources[0].title,'2')
  assert.equal((await api.search(args)).sources[0].title,'1')
})

test('gzip, brotli and deflate respect wire and expanded sizes',async()=>{
  for(const [name,encode] of [['gzip',gzipSync],['br',brotliCompressSync],['deflate',deflateSync]]){
    const input=Buffer.from('内容'.repeat(3000))
    const stream=()=>Object.assign(Readable.from([encode(input)],{objectMode:false}),{headers:{'content-encoding':name}})
    const signal=AbortSignal.timeout(2000)
    assert.deepEqual(await readBody(stream(),input.length,signal),input)
    await assert.rejects(readBody(stream(),200,signal),/too large/)
    await assert.rejects(readBody(stream(),1,signal),/too large/)
  }
})
test('encoding from meta tag and invalid header fallback',()=>{
  const data=Buffer.concat([Buffer.from('<meta charset=gbk>'),Buffer.from('d6d0cec4','hex')])
  assert.match(decodeText(data,'text/html'),/中文/)
  assert.equal(decodeText(Buffer.from('汉字'),'text/plain;charset=none'),'汉字')
})
test('a cancelled subscriber does not kill another query',async()=>{
  let calls=0
  const api=createSearch({drivers:{mwmbl:async(p,signal)=>{
    calls++
    await delay(10,null,{signal})
    return [{url:'https://example.org/a',title:'alpha'}]
  }}})
  const args={query:'alpha',engines:['mwmbl']}
  const ctrl=new AbortController()
  const one=api.search(args,ctrl.signal),two=api.search(args)
  ctrl.abort()
  await assert.rejects(one,{name:'AbortError'})
  assert.equal((await two).sources.length,1)
  assert.equal(calls,1)
})
test('last subscriber frees queue and signals driver',async()=>{
  const queue=new Map(),ctrl=new AbortController()
  let signal
  const pending=shared(queue,'work',1,ctrl.signal,s=>{signal=s;return delay(5000,null,{signal:s})})
  assert.throws(()=>shared(queue,'second',1,null,()=>{}),/queue full/)
  ctrl.abort()
  await assert.rejects(pending)
  assert.equal(queue.size,0)
  assert.equal(signal.aborted,true)
})
test('concurrent range reads share documents and preserve provenance',async()=>{
  let calls=0
  const url='https://example.org/manual'
  const read=createReader(null,async()=>{
    calls++
    return {type:'text/plain',url,bytes:Buffer.from('abc'),text:()=>'abc'}
  })
  const [first,next]=await Promise.all([read({url,length:2}),read({url,offset:2})])
  assert.equal(calls,1)
  assert.equal(first.content+next.content,'abc')
  assert.match(first.digest,/^[a-f0-9]{64}$/)
  assert.equal(first.digest,next.digest)
  assert.equal(first.fetchedAt,next.fetchedAt)
  assert.equal(read.stats().merged,1)
  assert.equal(read.stats().downloads,1)
})
test('host refusal blocks further downloads across paths',async()=>{
  let calls=0
  const read=createReader(null,async()=>{calls++;throw Object.assign(Error('stop'),{status:429,wait:5000000})})
  await assert.rejects(read({url:'https://example.com/a'}),/stop/)
  await assert.rejects(read({url:'https://example.com/b'}),e=>e.status===429&&e.wait>4900000)
  assert.equal(calls,1)
})
test('site constraint enforces hostname boundary',()=>{
  const p=analyze('site:example.org alpha',new Map())
  const rows=['example.org','a.example.org','notexample.org','example.org.net'].map(host=>({url:'https://'+host,title:'alpha'}))
  assert.equal(rank(p,[['bingcn',rows]],10).sources.length,2)
})
test('component numbers outrank vendor names without rewriting exact searches',()=>{
  const p=analyze('Analog Devices AD620 datasheet',new Map())
  assert.ok(p.webQuery.startsWith('AD620 '))
  const rows=[{title:'Analog Devices',url:'https://example.org'},{title:'AD620',url:'https://example.org/part'}]
  assert.deepEqual(rank(p,[['bingcn',rows]],5).sources.map(r=>r.title),['AD620'])
  const exact='site:example.com AD620 datasheet'
  assert.equal(analyze(exact).webQuery,exact)
})
test('off-topic semantic pages do not displace the requested source',()=>{
  const p=analyze('Falcon camera documentation',new Map())
  const docs=[{url:'https://example.org/docs',title:'Network settings',semantic:true,relevance:7}]
  assert.equal(rank(p,[['docs',docs]],3).sources.length,0)
})
test('credential-like public queries never reach drivers',async()=>{
  let calls=0
  const api=createSearch({drivers:{docs:async()=>[],mwmbl:async()=>{calls++;return []}}})
  const query='example api_key=synthetic'
  await assert.rejects(api.search({query,engines:['mwmbl']}),/credential/)
  await api.search({query,engines:['docs']})
  assert.equal(calls,0)
})
test('exact public identifiers use a specialist without broad disclosure',async()=>{
  for(const [q,id] of [['GitHub org/project','github'],['pmid:12345','europepmc'],['cargo add tokio','crates'],['doi:10.1000/xyz','crossref']])
    assert.deepEqual(choose(analyze(q)),[id])
  const driver=sources(null,null,async url=>{
    assert.equal(url,'https://api.github.com/repos/org/project')
    return {text:()=>JSON.stringify({full_name:'org/project',html_url:'https://github.com/org/project'})}
  })
  assert.equal((await driver.github(analyze('GitHub 开源仓库 org/project')))[0].title,'org/project')
})
