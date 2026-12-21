import test from 'node:test'
import assert from 'node:assert/strict'
import {createSearch,sources} from './search.mjs'
import {deepResearch} from './evidence.mjs'
import {abstractUrl,createReader} from './reader.mjs'

const record={id:'https://openalex.org/W123',title:'coral bleaching',is_retracted:false,
  abstract_inverted_index:{bleaching:[1],coral:[0,2],温度:[3]}}
const url=abstractUrl(record.id)
function jsonPage(url,data){
  const bytes=Buffer.from(JSON.stringify(data))
  return {url,bytes,type:'application/json',text:()=>bytes.toString()}
}

test('indexed abstracts are explicitly attributed and reproducible from exact positions',async()=>{
  const read=createReader(null,async target=>{
    if(target===url)return jsonPage(url,record)
    assert.equal(new URL(target).searchParams.get('filter'),'is_retracted:false,has_abstract:true')
    return jsonPage(target,{results:[record,{...record,id:'https://other.example/W9'},{...record,id:'https://openalex.org/W9',is_retracted:true}]})
  })
  const {search}=createSearch({drivers:sources(null,null,read.guardedGet)})
  const compare=deepResearch(search,read)
  const data=await compare({query,abstracts:true})
  assert.equal(data.citations.length,1)
  const [c]=data.citations
  assert.equal(c.url,url)
  assert.equal(c.evidenceType,'indexed-abstract')
  assert.equal(c.excerpt,'coral bleaching coral 温度')
  const second=await read({url,offset:6,length:9})
  assert.equal(second.content,'bleaching')
  assert.equal(second.digest,c.documentHash)
  await assert.rejects(compare({query,abstracts:true,openAccess:true}),/abstracts/)
  await assert.rejects(compare({query,abstracts:true,urls:[url]}),/seed URLs/)
  await assert.rejects(compare({query,abstracts:'false'}),/boolean/)
})

test('do not fabricate abstracts from missing, conflicting, oversized or retracted data',async()=>{
  for(const patch of [{is_retracted:true},{id:'https://openalex.org/W9'},
    ...[null,{}, {a:[1]}, {a:[0],b:[0]}, {a:[-1]}, {a:[0.1]}, {a:[1e9]}, {a:[0,'1']},
      {['x'.repeat(50000)]:[0,1]}].map(abstract_inverted_index=>({abstract_inverted_index}))]){
    const read=createReader(null,async()=>jsonPage(url,{...record,...patch}))
    await assert.rejects(read({url}),/invalid or unavailable abstract/i)
  }
  const ordinary='https://example.org/data'
  const read=createReader(null,async()=>jsonPage(ordinary,record))
  assert.equal((await read({url:ordinary})).format,'text')
})

test('host refusal is shared across search and abstract reads in both directions',async()=>{
  for(const readerFirst of [true,false]){
    let calls=0
    const read=createReader(null,async()=>{calls++;throw Object.assign(Error('busy'),{status:429})})
    const {search}=createSearch({drivers:sources(null,null,read.guardedGet)})
    if(readerFirst)await assert.rejects(read({url}),/busy/)
    assert.equal((await search(options)).outcome,'unavailable')
    await assert.rejects(read({url}),/cooldown/)
    assert.equal(calls,1)
  }
})

const query='coral bleaching'
const options={query,maxResults:10,engines:['openalex']}
test('OA discovery excludes restricted candidates and keeps ordinary DOI cache separate',async()=>{
  const calls=[]
  const work={id:'https://openalex.org/W1',doi:'https://doi.org/10.1234/example',title:query,publication_year:2022,is_retracted:false}
  const candidate=(pdf_url,landing_page_url)=>({...work,best_oa_location:{is_oa:true,pdf_url,landing_page_url}})
  const drivers=sources(null,null,async url=>{
    const filter=new URL(url).searchParams.get('filter')
    calls.push(filter)
    const results=filter?[
      candidate('http://example.org/insecure'),candidate('https://127.0.0.1/private'),
      candidate('https://example.org/paper?signature=private',work.doi),
      {...candidate('https://example.org/withdrawn'),is_retracted:true},
      {...work,best_oa_location:{is_oa:false,pdf_url:'https://example.org/closed'}},
      candidate(null,'https://example.org/paper')]:[work]
    return {text:()=>JSON.stringify({results})}
  })
  const {search}=createSearch({drivers})
  assert.equal((await search(options)).sources[0].url,work.doi)
  const oa=await search({...options,openAccess:true})
  assert.deepEqual(oa.sources.map(r=>r.url),['https://example.org/paper'])
  assert.equal((await search(options)).cached,true)
  assert.deepEqual(calls,[null,'is_retracted:false,is_oa:true'])
  const compare=deepResearch(search,async({url})=>({url,content:'A study of coral bleaching and temperature. '.repeat(10)}))
  const result=await compare({query,openAccess:true})
  assert.equal(result.citations[0].discovery,'OpenAlex OA')
  assert.match(result.citations[0].record,/W1/)
  await assert.rejects(compare({query,openAccess:true,urls:[work.doi]}),/seed URLs/)
  await assert.rejects(compare({query,openAccess:'false'}),/boolean/)
  assert.equal(calls.length,2)
})
test('OpenAlex denial also cools down OA discovery',async()=>{
  let calls=0
  const {search}=createSearch({drivers:{openalex:async()=>{calls++;throw Object.assign(Error(),{status:429})}}})
  await search(options)
  assert.match((await search({...options,openAccess:true})).content,/cooldown/)
  assert.equal(calls,1)
})
