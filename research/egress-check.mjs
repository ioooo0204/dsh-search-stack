// Exercise installed modules, not a logged-in UI. Persist only aggregated observations.
import {channel} from 'node:diagnostics_channel'
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {digest} from './audit.mjs'

const [mode,profile]=process.argv.slice(2)
if(mode!=='--public'||!profile)throw Error('Expected --public <profile>')
const dir=resolve(profile,'local-research'),root=join(dir,'data')
const pin=JSON.parse(readFileSync(join(root,'install.json'),'utf8'))
assert.equal(digest(dir),pin.digest)
const installed=file=>import(pathToFileURL(join(dir,'research',file)))
const {service}=await installed('service.mjs')
const {readState}=await installed('search.mjs')
const state=readState(root)
mkdirSync('.research',{recursive:true})
const temp=mkdtempSync(resolve('.research/egress-'))
const events=[]
const tracked=[]
function observe(name,callback){
  const ch=channel(name)
  ch.subscribe(callback)
  tracked.push(()=>ch.unsubscribe(callback))
}
function record(origin,path,headers){
  const url=new URL(path,origin)
  const auth=!!(url.username||url.password)||[...url.searchParams.keys()].some(k=>/key|token|signature|secret/i.test(k))||
    /(?:^|[\r\n])(?:proxy-authorization|authorization|cookie|x-api-key)\s*:/i.test(headers)
  events.push({host:url.hostname,auth,secure:url.protocol==='https:'})
}
observe('http.client.request.start',({request:r})=>record(r.protocol+'//'+r.host,r.path,r.getHeaderNames().join(':\n')+':'))
observe('undici:request:create',({request:r})=>record(r.origin,r.path,Array.isArray(r.headers)?r.headers.join(':\n')+':':r.headers))
let api
try{
  writeFileSync(join(temp,'state.json'),JSON.stringify({...state,cache:[],recent:[]}))
  const cooldown='reader-cooldown.json'
  if(existsSync(join(root,cooldown)))writeFileSync(join(temp,cooldown),readFileSync(join(root,cooldown)))
  api=await service({root,profile,stateDir:temp})
  const calls=await Promise.all(Array.from({length:80},()=>api.search({query:'RFC 9110',maxResults:1})))
  const url='https://www.rfc-editor.org/rfc/rfc9110.html'
  assert.ok(calls.every(r=>r.sources[0]?.url===url))
  assert.equal(api.stats().recent.samples,1)
  await assert.rejects(api.search({query:'client_secret=example123',engines:['bingcn']}),/credential/)
  assert.equal(events.length,0)
  const pages=await Promise.all(Array.from({length:25},()=>api.read({url,length:1000})))
  assert.ok(pages.every(r=>r.digest===pages[0].digest&&/HTTP Semantics/i.test(r.content)))
  const rfcDownloads=api.stats().reader.downloads
  assert.equal(rfcDownloads,1)
  assert.deepEqual(events.map(r=>r.host),['www.rfc-editor.org'])
  const rss=await api.search({query:'财经新闻'})
  assert.ok(rss.sources.length&&rss.sources.every(r=>r.publishedAt))
  assert.equal(events[1]?.host,'www.chinanews.com.cn')
  const papers=await api.deep({query:'coral bleaching temperature',abstracts:true,maxPages:1})
  assert.equal(papers.citations[0]?.evidenceType,'indexed-abstract')
  assert.deepEqual(events.slice(2).map(r=>r.host),['api.openalex.org','api.openalex.org'])
  assert.ok(events.every(r=>r.secure&&!r.auth))
  const result={at:new Date().toISOString(),scope:'installed service, Node HTTP and Undici requests only',
    offlineQueries:calls.length,offlineRequests:0,credentialRejected:true,reads:pages.length,
    rfcDownloads,newsResults:rss.sources.length,abstracts:papers.citations.length,events}
  writeFileSync('.research/egress.local.json',JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result))
}finally{
  for(const off of tracked)off()
  api?.close()
  if(temp.startsWith(resolve('.research/egress-')))rmSync(temp,{recursive:true,force:true})
}
