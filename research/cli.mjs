import { parseArgs } from 'node:util'
import { resolve, join } from 'node:path'
import { service } from './service.mjs'
import { readState, summary } from './search.mjs'
import { dashboard } from './dashboard.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
const {values,positionals:[command,input]}=parseArgs({allowPositionals:true,options:{
  profile:{type:'string'},data:{type:'string'},catalog:{type:'string'},offset:{type:'string'},
  length:{type:'string'},engines:{type:'string'},render:{type:'boolean'},
  python:{type:'string'},page:{type:'string'},ocr:{type:'boolean'},tables:{type:'boolean'},
  noCache:{type:'boolean'},newsHours:{type:'string'},followUp:{type:'string'},url:{type:'string',multiple:true}
}})
const root=resolve(values.data ?? '.research')
if(command==='status'||command==='dashboard'){
  const info=summary(readState(root))
  if(command==='dashboard'){
    mkdirSync(root,{recursive:true,mode:0o700})
    const output=join(root,'dashboard.html')
    writeFileSync(output,dashboard(info))
    console.log(output)
  } else console.log(JSON.stringify(info,null,2))
} else {
  const catalog=values.catalog??(values.data?join(root,'catalog.local.json'):'catalog.local.json')
  const api=await service({root,profile:values.profile,catalog,python:values.python})
  try {
    const r=command==='search'?await api.search({query:input,engines:values.engines?.split(','),noCache:values.noCache,
      newsHours:values.newsHours===undefined?undefined:Number(values.newsHours)})
      :command==='read'?await api.read({url:input,offset:Number(values.offset??0),length:Number(values.length??16000),
        render:values.render,ocr:values.ocr,tables:values.tables,page:values.page===undefined?undefined:Number(values.page)})
      :command==='compare'?await api.deep({query:input,followUp:values.followUp,urls:values.url,maxPages:6})
      :['find','remember','forget'].includes(command)?await api.library({action:command,query:input,url:input})
      :null
    if (!r) throw Error('Use search, read, compare, find, remember, forget, status or dashboard')
    console.log(JSON.stringify(r,null,2))
  } finally {api.close()}
}
