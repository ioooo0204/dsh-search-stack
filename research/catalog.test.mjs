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

test('translate full phrases once and keep native exact headings above English equivalents',()=>{
  assert.deepEqual(analyze('PostgreSQL 窗口函数').translations,['window function'])
  assert.deepEqual(analyze('Node.js ファイルシステム').translations,['file system'])
  const rows=['zh','en'].map(lang=>{
    const seed=seeds.find(s=>s.topic==='kubernetes'&&s.lang===lang)
    return {...seed,index:seed.url,title:lang==='zh'?'容器':'Containers',terms:''}
  })
  assert.equal(lookupDocs(analyze('Kubernetes 容器',makeIndex(rows)))[0].title,'容器')
})
test('a real numbered subsection or article heading can surface its parent page',()=>{
  const seed=seeds.find(s=>s.topic==='python'&&s.lang==='zh')
  const doc={...seed,index:seed.url,title:'第九章',terms:' 9.8. 迭代器 9.9. 生成器'}
  assert.match(lookupDocs(analyze('Python 生成器',makeIndex([doc])))[0].title,/生成器/)
  const go=seeds.find(s=>s.topic==='go')
  const article={...go,index:go.url,title:'Guide',terms:'',sections:['Concurrency']}
  assert.equal(lookupDocs(analyze('Go 并发',makeIndex([article])))[0].title,'Guide · Concurrency')
})
