// Run the installed JS/Python pair in a disposable directory, with no personal state.
import {join,dirname,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {mkdirSync,mkdtempSync,realpathSync,readFileSync,copyFileSync,rmSync} from 'node:fs'
import assert from 'node:assert/strict'
import {modelNames,verifyModel} from './models.mjs'

const [mode,profile]=process.argv.slice(2)
if(mode!=='--public'||!profile)throw Error('Use --public <profile>')
const app=join(profile,'local-research')
const data=join(app,'data')
const {service}=await import(pathToFileURL(join(app,'research/service.mjs')))
mkdirSync('.research',{recursive:true})
const base=realpathSync('.research')
const root=mkdtempSync(join(base,'library-'))
let api
try{
  mkdirSync(join(root,'models'))
  for(const name of ['catalog.local.json','vectors.npz',...modelNames.map(n=>'models/'+n)])
    copyFileSync(join(data,name),join(root,name))
  verifyModel(join(root,'models'))
  const {python}=JSON.parse(readFileSync(join(data,'install.json'),'utf8'))
  api=await service({root,profile,python})
  const url='https://www.rfc-editor.org/rfc/rfc9110.txt'
  const status=()=>api.library({action:'status'})
  assert.equal((await status()).pages,0)
  const start=Date.now()
  const saved=await api.library({action:'remember',url},AbortSignal.timeout(39000))
  assert.equal(saved.saved,true)
  assert.equal(saved.partial,true)
  assert.equal(saved.storedCharacters,100000)
  const storedMs=Date.now()-start
  const hits=await api.library({action:'find',query:'authority Host header field'})
  assert.ok(hits.some(r=>r.offset>36000&&/authority/i.test(r.excerpt)))
  for(const r of hits){
    const page=await api.read({url:r.url,offset:r.offset,length:r.length})
    assert.equal(page.content,r.excerpt)
    assert.equal(page.digest,r.documentHash)
  }
  assert.equal((await api.library({action:'forget',url})).removed,1)
  assert.equal((await status()).pages,0)
  console.log(JSON.stringify({storedMs,chunks:saved.chunks,verified:hits.length,latestOffset:Math.max(...hits.map(r=>r.offset)),downloads:api.stats().reader.downloads}))
}finally{
  api?.close()
  if(dirname(realpathSync(root))===base&&resolve(root)===realpathSync(root))rmSync(root,{recursive:true})
}
