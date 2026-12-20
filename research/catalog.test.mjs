import test from 'node:test'
import assert from 'node:assert/strict'
import {seeds,durable} from './catalog.mjs'
import {analyze,lookupDocs,makeIndex} from './rank.mjs'
import {createSearch} from './search.mjs'

const nasa=seeds.find(s=>s.topic==='nasa')
const row=(title,path)=>({...nasa,title,index:nasa.url,terms:'',url:new URL(path,nasa.url).href})
const records=[row('NASA Science','/'),row('Mars','/mars/'),row('Mars','/news-mars/')]
const index=makeIndex(records)
test('institutions are enabled only for available, origin-bound records',()=>{
  assert.equal(analyze('NASA',new Map()).subjects.size,0)
  assert.equal(analyze('nonasa',index).subjects.size,0)
  assert.ok(analyze('美国宇航局',index).subjects.has('nasa'))
  assert.equal(makeIndex([{...records[0],topic:'nist'}]).size,0)
  assert.equal(makeIndex([row('Wrong','https://example.org/')]).size,0)
})
test('directory search distinguishes sections, news, exact entry points and translations',()=>{
  for(const q of ['NASA Mars','美国宇航局 火星']){
    const rows=lookupDocs(analyze(q,index))
    assert.equal(rows[0].url,records[1].url)
    assert.ok(rows[0].relevance<12)
  }
  assert.equal(lookupDocs(analyze('NASA 官网',index))[0].url,records[0].url)
  assert.equal(durable(row('News','/2026/04/story/')),null)
  assert.equal(durable(row('Read more','/read/')),null)
  assert.equal(durable(row('Featured story','/')).title,'nasa')
  assert.equal(durable(row('Library','/library/')).title,'Library')
})
test('a timely query still contacts live sources despite an exact offline match',async()=>{
  let calls=0
  const web=async()=>{calls++;return []}
  const api=createSearch({items:records,drivers:{docs:lookupDocs,bingcn:web,mwmbl:web}})
  await api.search({query:'NASA 官网'})
  assert.equal(calls,0)
  await api.search({query:'NASA 官网 最新'})
  assert.equal(calls,2)
  await api.search({query:'NASA 官网 最新',engines:['docs']})
  assert.equal(calls,2)
})
test('preserve diacritics and non-Latin terms when rewriting web queries',()=>{
  for(const q of ['résumé français history','русский язык web test','한국어 검색 test code','العربية دليل website project','भारतीय विज्ञान site:example.org']){
    const p=analyze(q,index)
    assert.equal(p.globalQuery,q)
    assert.ok(p.terms.some(t=>/[^\x00-\x7f]/.test(t)))
  }
})
