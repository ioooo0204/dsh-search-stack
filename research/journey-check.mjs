import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {service} from './service.mjs'
import {readState} from './search.mjs'
import assert from 'node:assert/strict'

// End-to-end public queries. No seed URLs or source restrictions in the submitted requests.
const cases=[
  ['mars','NASA Mars two moons names','nasa.gov',/phobos/i,/deimos/i],
  ['git','Git 暂存未完成的工作 git stash pop','git-scm.com',/stash pop/i,/stash (?:apply|list|push)/i],
  ['css','MDN CSS position sticky top scrolling','mozilla.org',/sticky/i,/scroll/i],
  ['nature','WWF giant panda diet bamboo','worldwildlife.org|wwf.org.uk|panda.org',/panda/i,/bamboo/i],
  ['time','BIPM SI second caesium frequency','bipm.org',/caesium|cesium/i,/9[ ,]*192[ ,]*631[ ,]*770/],
  ['island','Galapagos Islands UNESCO World Heritage Ecuador','unesco.org',/gal[aá]pagos/i,/ecuador/i],
  ['python','Python pathlib Path.read_text encoding','python.org',/read_text/i,/encoding/i],
  ['books','Project Gutenberg Pride and Prejudice Jane Austen','gutenberg.org',/pride and prejudice/i,/austen/i],
  ['museum','大英博物馆 罗塞塔石碑 Rosetta Stone','britishmuseum.org',/rosetta/i,/egypt|greek|hieroglyph/i],
  ['rail','JR東日本 Suica チャージ 上限','jreast.co.jp',/チャージ/,/20,?000|2万/],
  ['unicode','Unicode emoji skin tone modifier','unicode.org',/skin tone/i,/modifier/i],
  ['rust','Rust borrow mutable reference only one at a time','rust-lang.org',/mutable reference/i,/at a time|at the same time/i]
]
const [mode,profile,label,assets]=process.argv.slice(2)
const openAccess=mode==='--literature'
const abstracts=mode==='--abstracts'
const installed=mode==='--installed-abstracts'
if((!installed&&!openAccess&&!abstracts&&mode!=='--public')||!profile||!/^[-a-z0-9]+$/.test(label))throw Error('Expected --public, --abstracts, --installed-abstracts or --literature <profile> <label>')
const fresh=[
  ['migration','monarch butterfly migration',null,/monarch/i,/migrat/i],
  ['earth','earthquake early warning Japan',null,/early warning/i,/japan/i],
  ['solar','perovskite solar cell stability',null,/perovskite/i,/stability/i]
]
const alternatives=[
  ['nature','giant panda diet bamboo',null,/panda/i,/bamboo/i],
  ['island','Galapagos Islands Ecuador',null,/gal[aá]pagos/i,/ecuador/i],
  ['museum','Rosetta Stone Egypt',null,/rosetta/i,/egypt|greek|hieroglyph/i],
  ['ocean','coral bleaching temperature',null,/bleaching/i,/temperature/i],
  ['ice','Greenland ice sheet mass loss',null,/greenland/i,/mass loss/i],
  ['space','Saturn rings Cassini',null,/rings/i,/cassini/i]
]
const root=join(profile,'local-research/data'),stateDir='.research/journey'
mkdirSync(stateDir,{recursive:true})
const state=readState(stateDir)
for(const [name,m] of Object.entries(readState(root).metrics))if(m.until>Date.now()&&m.until>(state.metrics[name]?.until??0))state.metrics[name]=m
writeFileSync(join(stateDir,'state.json'),JSON.stringify({...state,cache:[]}))
const cooldown='reader-cooldown.json'
const denials={}
for(const dir of [root,stateDir]){
  const file=join(dir,cooldown)
  if(!existsSync(file))continue
  for(const [key,v] of Object.entries(JSON.parse(readFileSync(file,'utf8')))){
    if(/^[0-9a-f]{64}$/.test(key)&&v.until>Date.now()&&v.until>(denials[key]?.until??0))
      denials[key]={until:v.until,status:v.status}
  }
}
writeFileSync(join(stateDir,cooldown),JSON.stringify(denials),{mode:0o600})
const python=JSON.parse(readFileSync(join(root,'install.json'),'utf8')).python
const moduleRoot=join(profile,'local-research/research')
const launch=installed?(await import(pathToFileURL(join(moduleRoot,'service.mjs')))).service:service
const api=await launch({root:assets??root,python,profile,stateDir})
const independent=installed?(await import(pathToFileURL(join(moduleRoot,'reader.mjs')))).createReader(null,undefined,null,stateDir):null
const results=[]
try{
  for(const [id,query,domains,...markers] of installed?fresh:openAccess||abstracts?alternatives:cases){
    const start=Date.now()
    const result=await api.deep({query,maxPages:installed?2:3,openAccess,abstracts:installed||abstracts})
    const row={id,ms:Date.now()-start,route:result.rounds[0]?.route,timeout:result.timedOut,
      failures:result.failures.map(f=>f.reason),citations:[],
      failedHosts:result.failures.filter(f=>f.url).map(f=>new URL(f.url).hostname)}
    for(const c of result.citations){
      const target=domains?.split('|').some(host=>host===c.host||c.host.endsWith('.'+host))
      if(abstracts||installed)assert.equal(c.evidenceType,'indexed-abstract')
      const hit=(installed||abstracts||openAccess||target)&&markers.every(re=>re.test(c.excerpt.replace(/\s+/g,' ')))
      row.citations.push({host:c.host,target,hit,offset:c.offset,hash:c.rawHash,record:c.record,type:c.evidenceType})
      if(hit){
        const check=await (independent??api.read)({url:c.url,offset:c.offset,length:c.excerpt.length})
        assert.equal(check.digest,c.documentHash)
        assert.equal(check.content,c.excerpt)
        assert.equal(createHash('sha256').update(check.content).digest('hex'),c.rawHash)
        if(installed)row.citations.at(-1).independentRead=true
      }
    }
    row.hit=row.citations.some(c=>c.hit)
    console.log(id,row.hit,row.ms,row.citations.map(c=>c.host).join(','),row.failures.join(','))
    results.push(row)
    writeFileSync('.research/journey-'+label+'.json',JSON.stringify(results,null,2)+'\n')
    if(!row.route?.startsWith('docs=nonempty')||row.route.includes(','))await pause(1250)
  }
  const times=results.map(r=>r.ms).sort((a,b)=>a-b)
  console.log(installed||abstracts?'abstracts':openAccess?'literature':'target '+results.filter(r=>r.citations.some(c=>c.target)).length,'hit',results.filter(r=>r.hit).length,
    'p50',times[Math.ceil(times.length*.5)-1],'p95',times[Math.ceil(times.length*.95)-1],'fallbacks',api.stats().fallbacks)
}finally{api.close()}
