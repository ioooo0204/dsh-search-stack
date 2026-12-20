import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { deepResearch, passages } from './evidence.mjs'

const urls=['https://example.org/a','https://example.net/b','https://example.org/c']
const offline=()=>assert.fail('Unexpected discovery')
const digest=s=>createHash('sha256').update(s).digest('hex')

test('cross-chunk and late matches round-trip at UTF-16 offsets with a single snapshot',async()=>{
  const text='📄'.repeat(49999)+'alpha beta'+' '.repeat(120000)+'omega'
  let reads=0
  const read=async({url,offset=0,length})=>{
    reads++
    return {url,offset,content:text.slice(offset,offset+length),digest:digest(text),
      nextOffset:offset+length<text.length?offset+length:null}
  }
  const result=await deepResearch(offline,read)({query:'alpha beta',followUp:'omega',urls:[urls[0]]})
  assert.equal(reads,3)
  assert.deepEqual(result.rounds.map(r=>r.evidence),[[1],[2]])
  assert.match(result.citations[0].excerpt,/alpha beta/)
  assert.match(result.citations[1].excerpt,/omega/)
  for(const c of result.citations){
    assert.equal(c.documentHash,digest(text))
    assert.equal(c.rawHash,digest(text.slice(c.offset,c.offset+c.excerpt.length)))
    assert.equal(c.partial,false)
  }
})

test('inconsistent continuation cannot create a mixed citation',async()=>{
  for(const change of [{digest:'new'},{url:urls[1]},{offset:3}]){
    const result=await deepResearch(offline,async({url,offset=0})=>({
      content:'alpha',url,offset,digest:'old',nextOffset:offset?null:5,...(offset?change:{})
    }))({query:'alpha',urls:[urls[0]]})
    assert.equal(result.citations.length,0)
    assert.match(result.failures[0].reason,/changed/)
  }
})

test('follow-up reuses matching evidence without discovery beyond the page budget',async()=>{
  let calls=0
  const run=deepResearch(async()=>{calls++;return {sources:[{url:urls[0]}]}},async({url})=>({url,content:'alpha beta'}))
  const r=await run({query:'alpha',followUp:'beta',maxPages:1})
  assert.equal(calls,1)
  assert.deepEqual(r.rounds.map(x=>x.evidence),[[1],[1]])
  assert.equal(r.citations.length,1)
})

test('independent hosts overlap while a refusal suppresses same-host requests',async()=>{
  const visited=[]
  let busy=0,peak=0
  const run=deepResearch(offline,async({url})=>{
    visited.push(url)
    peak=Math.max(peak,++busy)
    await delay(5)
    busy--
    if(url===urls[0])throw {status:429}
    return {url,content:'alpha'}
  })
  const r=await run({query:'alpha',urls})
  assert.equal(peak,2)
  assert.deepEqual(visited,urls.slice(0,2))
  assert.equal(r.failures[0].reason,429)
})

test('near copies do not corroborate and numeric differences stay visible',async()=>{
  const text='alpha '+Array.from({length:75},(_,i)=>'word'+i).join(' ')
  const run=deepResearch(offline,async({url})=>({url,content:text+(url===urls[0]?' end':url===urls[1]?' etc':' 99')}))
  const r=await run({query:'alpha',urls})
  assert.equal(r.citations[1].similarTo,1)
  assert.equal(r.citations[2].similarTo,undefined)
  assert.deepEqual(r.common,[])
})

test('ASCII boundaries hold even where a window cuts a token',()=>{
  assert.equal(passages(' '.repeat(696)+'javascript','java').length,0)
  assert.equal(passages(' '.repeat(179)+'xjava','java').length,0)
  assert.ok(passages('validators','validator').length)
})
