import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {dependencies} from './deps.mjs'
import {request} from './network.mjs'
import * as candidate from './search.mjs'
import assert from 'node:assert/strict'

const [flag,profile]=process.argv.slice(2)
if(flag!=='--public'||!profile)throw Error('Expected --public <profile>')
const installed=await import(pathToFileURL(join(profile,'local-research/research/search.mjs')))
const {load}=await dependencies(profile)('cheerio')
const time=Date.now()
const snapshots=new Map()
const get=(url,signal)=>{
  if(!snapshots.has(url))snapshots.set(url,request(url,signal))
  return snapshots.get(url)
}
const state=candidate.readState(join(profile,'local-research/data'))
const results=[]
for(const [id,query] of [['people','新闻'],['ithome','新闻'],['chinanews','新闻'],['oschina','新闻'],
    ['news','news Python'],['cnworld','国际新闻'],['npr','news']]){
  if(state.metrics[id]?.until>time){results.push({id,status:'cooldown'});continue}
  const row={id}
  for(const [key,version] of Object.entries({installed,candidate})){
    if(!version.engines.includes(id))continue
    const api=version.createSearch({drivers:version.sources(load,null,get),now:()=>time,timeout:7000})
    const out=await api.search({query,engines:[id],maxResults:12})
    const dates=out.sources.map(r=>Date.parse(r.publishedAt??r.submittedAt??r.snippet))
    const invalid=dates.filter(t=>!Number.isFinite(t)||t>time||t<time-7*86400000).length
    const ordered=dates.every((stamp,i)=>!i||stamp<=dates[i-1])
    if(key==='candidate'){assert.equal(invalid,0);assert.ok(ordered)}
    row[key]={outcome:out.outcome,count:dates.length,invalid,ordered,
      newest:dates.length?new Date(Math.max(...dates.filter(Number.isFinite))).toJSON():null,
      excluded:out.newsWindow?.excluded}
  }
  results.push(row)
  console.log(id,row.installed?.invalid,'=>',row.candidate.invalid,row.candidate.count,row.candidate.outcome)
}
await mkdir('.research',{recursive:true})
await writeFile('.research/news.local.json',JSON.stringify({asOf:new Date(time),results},null,2)+'\n')
