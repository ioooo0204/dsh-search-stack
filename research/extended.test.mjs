import test from 'node:test'
import assert from 'node:assert/strict'
import {sampleHealth,requireInterfaces,probe} from './audit.mjs'
import {deepResearch} from './evidence.mjs'
import {createReader} from './reader.mjs'
import {choose,feedTerms} from './search.mjs'
import {analyze,rank} from './rank.mjs'
import {gradeResearch} from '../verify/profile.mjs'
import {diagnose} from '../verify/doctor.mjs'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('independent preflight needs pinned direct libraries but no market plugins',t=>{
  const dir=mkdtempSync(join(tmpdir(),'research-standalone-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pkg=(name,value)=>{
    const folder=name?join(dir,'node_modules',name):dir
    mkdirSync(folder,{recursive:true})
    writeFileSync(join(folder,'package.json'),JSON.stringify(value))
  }
  const host=version=>{for(const id of ['dsh','dsh-base','dsh-web','dsh-tool-web','dsh-web-fetch-http','dsh-settings','dsh-tools']){
    const name='@deepseek-ai/'+id
    pkg(name,{name,version})
  }}
  host('0.3.0-rc.2')
  const dependencies={cheerio:'1.2.0',unpdf:'2.2.3','playwright-core':'1.65.2'}
  for(const [name,version] of Object.entries(dependencies))pkg(name,{name,version})
  pkg('',{dependencies})
  const check=()=>diagnose(dir,dir,{standalone:true})
  assert.equal(check().ok,true)
  assert.deepEqual(check().patches,[])
  host('0.4.1')
  assert.equal(check().ok,true)
  assert.equal(check().versionChanged,true)
  const name='@deepseek-ai/dsh-tool-web'
  pkg(name,{name,version:'0.3.0-rc.2'})
  assert.equal(check().checks.webPackageSet,false)
  host('broken')
  assert.equal(check().ok,false)
  host('0.4.1')
  delete dependencies.unpdf
  pkg('',{dependencies})
  assert.equal(check().ok,false)
})

test('missing host interfaces have actionable names',()=>{
  assert.throws(()=>requireInterfaces({web:{},tools:{}}),/web.registerSearchProvider.*tools.register/)
})

test('every startup probes local search without a warm result cache and rejects incompatible output',async()=>{
  const report=()=>({ok:true,checks:{tools:true,search:true}})
  const ctx={tools:{get:()=>({execute:()=>({content:'{"entries":200}'})})},web:{
    search:({engines,noCache})=>noCache&&engines.join()==='docs'?{sources:[{url:'https://www.rfc-editor.org/rfc/rfc9110.html'}]}:null
  }}
  const good=report()
  await probe(ctx,good)
  assert.equal(good.ok,true)
  ctx.web.search=()=>({sources:[]})
  const bad=report()
  await probe(ctx,bad)
  assert.equal(bad.ok,false)
  assert.equal(bad.checks.search,false)
  ctx.tools.get=()=>({execute:()=>({content:'invalid'})})
  const broken=report()
  await probe(ctx,broken)
  assert.equal(broken.checks.tools,false)
})

test('explicit official requests retain sections of a manual while broad searches diversify',()=>{
  const docs=[1,2,3].map(i=>({title:'runtime',url:'https://example.org/'+i,relevance:5}))
  const web=[{title:'runtime threading overview',url:'https://example.net/'}]
  const lookup=q=>rank(analyze(q,new Map()),[['docs',docs],['mwmbl',web]],3).sources
  assert.ok(lookup('runtime threading overview').some(r=>r.url===web[0].url))
  assert.ok(lookup('官方文档 runtime threading overview').every(r=>r.seenIn.includes('docs')))
})

test('runtime accepts bounded monitor history and rejects mismatched or extra fields',()=>{
  const checks=Object.fromEntries('versions installation active hostedOff optionalOff registry search fetch tools'.split(' ').map(k=>[k,true]))
  const digest='a'.repeat(64)
  const r={checks,digest,ok:true,at:12345}
  const history=sampleHealth([],r)
  const grade=rows=>gradeResearch({...r,history:rows},digest,r.at).status
  assert.equal(grade(history),'ready')
  for(const patch of [{failed:1},{samples:0},{last:12344},{extra:true},{day:1}])
    assert.equal(grade([{...history[0],...patch}]),'rejected')
  assert.equal(grade([...history,...history]),'rejected')
})

test('topic words survive removal of news suffixes',()=>{
  assert.deepEqual(feedTerms('科技新闻','ithome'),[])
  assert.ok(feedTerms('科技新闻','chinanews').includes('科技'))
  assert.deepEqual(feedTerms('Python 最新消息','oschina'),['python'])
  assert.ok(choose(analyze('AI 科技新闻')).includes('ithome'))
  assert.ok(choose(analyze('官方文档')).includes('docs'))
})
test('retain 30 UTC days of monitor samples without storing inputs',()=>{
  let history=[]
  for(let d=0;d<32;d++)history=sampleHealth(history,{ok:true,at:d*86400000,query:'hidden'})
  history=sampleHealth(history,{ok:false,at:31*86400000+1})
  assert.equal(history.length,30)
  assert.equal(history.at(-1).samples,2)
  assert.equal(history.at(-1).failed,1)
  assert.ok(!JSON.stringify(history).includes('hidden'))
})
test('explicit URLs never trigger discovery and citations reference exact text',async()=>{
  const text=' '.repeat(700)+'asyncio event loop'
  const compare=deepResearch(()=>assert.fail(),async({url})=>({url,content:text+new URL(url).host,nextOffset:null}))
  const r=await compare({query:'asyncio',followUp:'asyncio loop',maxPages:2,urls:['https://example.com','https://example.org']})
  assert.equal(r.hosts,2)
  assert.equal(r.rounds.length,2)
  assert.equal(r.citations[1].round,2)
  assert.equal(r.citations[0].excerpt,(text+'example.com').slice(r.citations[0].offset))
  assert.ok(r.common[0].terms.includes('asyncio'))
  await assert.rejects(compare({query:'loop',maxPages:7}))
})
test('duplicate excerpts are not counted as additional evidence',async()=>{
  const compare=deepResearch(()=>assert.fail(),async({url})=>({url,content:'testing asyncio'}))
  const r=await compare({query:'asyncio',urls:['https://example.com','https://example.net']})
  assert.equal(r.hosts,1)
  assert.equal(r.failures[0].reason,'duplicate')
})
test('PDF paging reuses bytes and separates extracted windows and modes',async()=>{
  let hits=0,calls=0
  const url='https://example.org/sample.pdf'
  const reader=createReader(null,async()=>{hits++;return {bytes:Buffer.from('%PDF-'),url,type:'application/pdf'}},{
    async call(op,args){calls++;assert.equal(op,'extract');return {content:'page '+args.page,nextPage:args.page+4}}
  })
  assert.equal((await reader({url,page:1,length:4})).nextOffset,4)
  assert.equal((await reader({url,page:1,offset:4})).content,' 1')
  assert.equal((await reader({url,page:5})).content,'page 5')
  await reader({url,page:5,tables:true})
  assert.equal(hits,1)
  assert.equal(calls,3)
  await assert.rejects(reader({url,page:0}),/Invalid page/)
})
