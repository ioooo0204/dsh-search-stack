import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {createReader} from './reader.mjs'
import {dependencies} from './deps.mjs'
import {analyze,makeIndex,lookupDocs,rank} from './rank.mjs'

// Only the first suggestion is fetched; both topic and expected origin are required.
const questions=[
  ['space','NASA Mars','nasa.gov','Mars'],
  ['museum','卢浮宫 tickets','louvre.fr','ticket'],
  ['statistics','国家统计局 统计数据','stats.gov.cn','数据'],
  ['library','国立国会図書館 利用','ndl.go.jp','利用'],
  ['software','MicroPython libraries','micropython.org','librar'],
  ['engineering','Zephyr kernel','zephyrproject.org','kernel'],
  ['standards','IETF RFC','ietf.org','RFC'],
  ['physics','CERN accelerators','cern','accelerator'],
  ['health','World Health Organization vaccines','who.int','vaccin'],
  ['science','中国科学院 科普','cas.cn','科普'],
  ['finance','中国人民银行 货币政策','pbc.gov.cn','货币政策'],
  ['archives','Library of Congress digital collections','loc.gov','collection']
]
const [flag,catalog,profile]=process.argv.slice(2)
if(!['--public','--offline','--changed'].includes(flag)||!catalog)throw Error('Expected --offline, --public or --changed, catalog, profile')
const previous=flag==='--changed'?JSON.parse(readFileSync('.research/collections.local.json')):[]
const index=makeIndex(JSON.parse(readFileSync(catalog)).items)
const read=createReader(dependencies(profile))
const rows=[]
for(const [id,query,domain,term] of questions){
  const plan=analyze(query,index)
  const row=rank(plan,[['docs',lookupDocs(plan)]],1).sources[0]
  const hit=!!row && (new URL(row.url).hostname===domain||new URL(row.url).hostname.endsWith('.'+domain))
  const result={id,hit,url:hit?row.url:null}
  const old=previous.find(r=>r.id===id)
  if(hit&&old?.url===row.url)Object.assign(result,old)
  else if(hit&&flag!=='--offline'&&![401,403,429].includes(old?.failure)){
    try{
      const r=await read({url:row.url,length:100000},AbortSignal.timeout(7000))
      result.matched=r.content.length>=120&&r.content.toLowerCase().includes(term.toLowerCase())
      result.characters=r.content.length
      result.digest=r.digest
    }catch(e){result.failure=e.status??e.name}
  }
  console.log(id,hit,result.matched??result.failure??'-',result.url)
  rows.push(result)
}
if(flag!=='--offline'){
  mkdirSync('.research',{recursive:true})
  writeFileSync('.research/collections.local.json',JSON.stringify(rows,null,2)+'\n')
}
console.log('domain',rows.filter(r=>r.hit).length,'text',rows.filter(r=>r.matched).length,'of',questions.length)
