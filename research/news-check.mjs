import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {dependencies} from './deps.mjs'
import {request} from './network.mjs'
import {createReader} from './reader.mjs'
import {analyze} from './rank.mjs'
import * as candidate from './search.mjs'
import assert from 'node:assert/strict'

const [flag,profile]=process.argv.slice(2)
if(flag!=='--public'||!profile)throw Error('Expected --public <profile>')
const installed=await import(pathToFileURL(join(profile,'local-research/research/search.mjs')))
const {load}=await dependencies(profile)('cheerio')
const time=Date.now()
const snapshots=new Map()
const profileReader=createReader(null,request,null,join(profile,'local-research/data'))
const reader=createReader(null)
const get=(url,signal)=>{
  if(profileReader.cooling(url))throw Error('Host cooldown')
  if(!snapshots.has(url))snapshots.set(url,reader.guardedGet(url,signal))
  return snapshots.get(url)
}
const state=candidate.readState(join(profile,'local-research/data'))
const results=[]
for(const [id,query] of [['people','新闻'],['ithome','新闻'],['chinanews','新闻'],['oschina','新闻'],
    ['news','news Python'],['cnworld','国际新闻'],['npr','news'],['cbsworld','world news'],
    ['itmedia','テクノロジーニュース'],['yahoojp','ニュース'],['arstech','tech news'],
    ['sciencedaily','science news'],['cnfinance','财经新闻'],['cndomestic','国内新闻'],
    ['cnsports','体育新闻'],['cnsociety','社会新闻']]){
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
const routes=[]
for(const query of ['财经新闻','体育新闻','国内新闻','社会新闻','今日のニュース','テクノロジーニュース','world news','science news','yesterday news','昨天的新闻','climate news']){
  const row={query}
  for(const [key,version] of Object.entries({installed,candidate})){
    const ids=version.choose(analyze(query))
    const entry=row[key]={ids}
    if(ids.some(id=>!results.some(r=>r.id===id&&r[key]))){entry.skipped=true;continue}
    const replay=url=>{assert.ok(snapshots.has(url));return snapshots.get(url)}
    const api=version.createSearch({drivers:version.sources(load,null,replay),now:()=>time})
    const out=await api.search({query})
    const dates=out.sources.map(r=>Date.parse(r.publishedAt??r.submittedAt))
    const start=new Date(time)
    start.setHours(0,0,0,0)
    const yesterday=/昨天|yesterday/.test(query)
    const end=yesterday?+start:time+1
    if(yesterday)start.setDate(start.getDate()-1)
    const since=yesterday||query.includes('今日')?+start:time-7*86400000
    entry.count=dates.length
    entry.observed=out.newsWindow?.observed
    entry.invalid=dates.filter(t=>!Number.isFinite(t)||t<since||t>=end).length
    if(key==='candidate'){assert.equal(entry.invalid,0);assert.ok(out.newsWindow)}
  }
  routes.push(row)
  console.log(query,row.installed.count,'=>',row.candidate.count)
}
await mkdir('.research',{recursive:true})
await writeFile('.research/news.local.json',JSON.stringify({asOf:new Date(time),results,routes},null,2)+'\n')
