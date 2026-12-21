import test from 'node:test'
import assert from 'node:assert/strict'
import {createSearch,sources} from './search.mjs'
import {deepResearch} from './evidence.mjs'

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
