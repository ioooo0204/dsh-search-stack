import {service} from './service.mjs'
import {readState} from './search.mjs'
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

// Fixed public cases. Each match requires a known host and (where applicable) a path.
const cases=[
  ['space','中国空间站 中国载人航天工程网',['cmse.gov.cn']],
  ['museum','故宫博物院 开放时间',['dpm.org.cn']],
  ['university','清华大学 招生信息',['tsinghua.edu.cn']],
  ['rail','铁路12306 官网',['12306.cn']],
  ['standards','国家标准全文公开系统',['samr.gov.cn']],
  ['science','NASA Webb space telescope',['nasa.gov','webbtelescope.org']],
  ['books','Project Gutenberg Hamlet Shakespeare',['gutenberg.org/ebooks']],
  ['music','オーケストラ NHK交響楽団',['nhkso.or.jp']],
  ['electronics','STM32F103C8 datasheet',['st.com']],
  ['pcb','KiCad PCB Editor manual',['kicad.org']],
  ['package','pip install requests',['pypi.org/project/requests']],
  ['crate','cargo add serde',['crates.io/crates/serde']],
  ['repo','GitHub rust-lang/rust',['github.com/rust-lang/rust']],
  ['repo-zh','GitHub 开源仓库 microsoft/vscode',['github.com/microsoft/vscode']],
  ['paper','doi:10.1038/nature14539',['doi.org/10.1038/nature14539','nature.com/articles/nature14539']],
  ['preprint','arxiv:1706.03762',['arxiv.org/abs/1706.03762']],
  ['site','site:python.org asyncio event loop',['python.org/3/library/asyncio']],
  ['site-zh','site:gov.cn 国务院 政策文件库',['gov.cn/zhengce']]
]
const holdout=[
  ['library','国家图书馆 官网',['nlc.cn']],
  ['weather','中国气象局 气象科普',['cma.gov.cn']],
  ['tourism','京都市観光協会 京都観光',['kyokanko.or.jp','kyoto.travel','kyoto-kankou.or.jp']],
  ['transport','東京都交通局 都営地下鉄',['kotsu.metro.tokyo.jp']],
  ['climate','NOAA climate data online',['ncei.noaa.gov']],
  ['museum-en','British Museum collection online',['britishmuseum.org/collection']],
  ['hardware','Raspberry Pi Pico documentation',['raspberrypi.com/documentation']],
  ['standards-en','Unicode character code charts',['unicode.org/charts']],
  ['datasheet','Texas Instruments LM358 datasheet',['ti.com']],
  ['literature','PMID:31452104',['europepmc.org/article/MED/31452104']],
  ['software','GitHub torvalds/linux',['github.com/torvalds/linux']],
  ['libraries','cargo add tokio',['crates.io/crates/tokio']],
  ['academic','arxiv:1810.04805',['arxiv.org/abs/1810.04805']],
  ['data','site:data.worldbank.org GDP',['data.worldbank.org/indicator']],
  ['zh-doc','site:docs.python.org Python 中文教程',['docs.python.org/zh-cn/3/tutorial']]
]
const [flag,profile,label,mode]=process.argv.slice(2)
if(flag!=='--public'||!profile||!/^[-a-z0-9]+$/.test(label)||label==='state'||(mode&&mode!=='--holdout'))throw Error('Expected --public <profile> <label> [--holdout]')
const data=join(profile,'local-research/data')
const output=resolve('.research/coverage')
const root=mode?resolve('.research'):output
mkdirSync(output,{recursive:true})
const state=readState(root)
for(const [name,m] of Object.entries(readState(data).metrics))if(m.until>Date.now()&&m.until>(state.metrics[name]?.until??0))state.metrics[name]=m
state.cache=[]
writeFileSync(join(root,'state.json'),JSON.stringify(state))
const python=mode?JSON.parse(readFileSync(join(data,'install.json'),'utf8')).python:undefined
const api=await service({profile,root,catalog:join(mode?root:data,'catalog.local.json'),python})
const report=[]
try{
  if(mode&&!api.stats().catalogAligned)throw Error('Build matching local vectors first')
  for(const [id,query,targets] of mode?holdout:cases){
    const start=Date.now()
    const out=await api.search({query,maxResults:5})
    const rank=out.sources.findIndex(r=>targets.some(t=>{
      const url=new URL(r.url),[host,...path]=t.split('/')
      return (url.hostname===host||url.hostname.endsWith('.'+host))&&url.pathname.startsWith('/'+path.join('/'))
    }))+1
    report.push({id,rank,ms:Date.now()-start,count:out.sources.length,route:out.content})
    console.log(id,rank,out.content)
    writeFileSync(join(output,label+'.json'),JSON.stringify(report,null,2)+'\n')
    await delay(1200)
  }
  console.log('target@3',report.filter(r=>r.rank&&r.rank<=3).length)
}finally{api.close()}
