import {readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {service} from './service.mjs'
import {readState} from './search.mjs'
import {urlKey} from '../docs/benchmark/common.mjs'

const [flag,profile,python]=process.argv.slice(2)
if(flag!=='--public'||!profile||!python)throw Error('Expected --public <profile> <python>')
const root=resolve('.research')
// Retain cooldowns and totals. Drop only this benchmark workspace's result cache.
const state=readState(root)
writeFileSync(resolve(root,'state.json'),JSON.stringify({...state,cache:[]}),{mode:0o600})
const suite=JSON.parse(readFileSync(new URL('../docs/benchmark/search-cases.json',import.meta.url))).search
const api=await service({root,profile,python})
const rows=[]
try{
  for(const {id,query,accept} of suite){
    const start=performance.now()
    const out=await api.search({query,maxResults:3})
    const hit=1+out.sources.findIndex(s=>accept.map(urlKey).includes(urlKey(s.url)))
    const row={id,hit,ms:Math.round(performance.now()-start),sources:out.sources.length,route:out.content,cached:out.cached}
    rows.push(row)
    console.log(id,hit,row.ms,row.route,row.cached)
    if(!out.cached && !/^docs=nonempty$/.test(row.route))await delay(3200)
  }
  writeFileSync(resolve(root,'live.local.json'),JSON.stringify(rows,null,2)+'\n')
  console.log('Hit@3',rows.filter(r=>r.hit).length,'/',rows.length,'worker',api.stats().local)
}finally{api.close()}
