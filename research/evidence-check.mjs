import {createReader} from './reader.mjs'
import {dependencies} from './deps.mjs'
import {deepResearch} from './evidence.mjs'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {mkdir,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

// Fixed public sources isolate passage selection from search-engine variability.
// Markers are evaluation labels only. Never write fetched bodies to the results.
const cases=[
  ['conditional','9110','If-Range validator strong comparison',['strong comparison','If-Range']],
  ['response','9110','503 Service Unavailable temporary overload',['temporary overload','503']],
  ['permanent','9110','308 Permanent Redirect future references',['future references','308']],
  ['limits','9110','413 Content Too Large Retry-After',['Retry-After','413']],
  ['partial','9110','206 Partial Content Content-Range',['Content-Range','206']],
  ['conflict','9110','409 Conflict current state target resource',['current state','409']],
  ['fresh','9111','heuristic freshness Last-Modified fraction',['fraction','last-modified']],
  ['stale','9111','must-revalidate disconnected gateway timeout',['disconnected','must-revalidate']],
  ['cookies','6265','HttpOnly non-HTTP APIs',['HttpOnly','non-HTTP']],
  ['expiry','6265','Max-Age Expires precedence',['Max-Age','precedence']],
  ['methods','9110','HTTP method OPTIONS communication options',['OPTIONS','communication options']],
  ['delete','9110','DELETE association target resource functionality',['association','functionality']]
]
const [flag,profile,baseline]=process.argv.slice(2)
if(flag!=='--public'||!profile)throw Error('Expected --public <profile> [--installed-baseline]')
const read=createReader(dependencies(profile))
const versions={candidate:deepResearch}
if(baseline==='--installed-baseline')versions.installed=(await import(pathToFileURL(join(profile,'local-research/research/evidence.mjs')))).deepResearch
const rows=[]
const offline=()=>assert.fail('Discovery during URL-only comparison')
for(const [id,rfc,query,terms] of cases){
  const url='https://www.rfc-editor.org/rfc/rfc'+rfc+'.txt'
  const row={id,rfc}
  for(const [name,make] of Object.entries(versions)){
    const result=await make(offline,read)({query,urls:[url]})
    const cite=result.citations[0]
    if(!cite){row[name]={hit:false,reason:result.failures[0]?.reason??'timeout'};continue}
    const page=await read({url,offset:cite.offset,length:cite.excerpt.length})
    assert.equal(page.content,cite.excerpt)
    assert.equal(page.digest,cite.documentHash)
    const match=text=>terms.every(t=>text.includes(t.toLowerCase()))
    const raw=cite.excerpt.toLowerCase()
    row[name]={hit:match(raw),joined:match(raw.replace(/\s+/g,' ')),offset:cite.offset,hash:cite.hash,documentHash:page.digest}
  }
  rows.push(row)
}
await mkdir('.research',{recursive:true})
await writeFile('.research/evidence.local.json',JSON.stringify(rows,null,2)+'\n')
for(const key of Object.keys(versions))console.log(key,'literal',rows.filter(r=>r[key].hit).length,'joined',rows.filter(r=>r[key].joined).length,'/',rows.length)
