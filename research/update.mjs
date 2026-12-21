import { existsSync, copyFileSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { digest, files, assetHash } from './audit.mjs'
import { modelNames,verifyModel } from './models.mjs'
import { execFileSync } from 'node:child_process'
import { makeIndex } from './rank.mjs'
import { diagnose } from '../verify/doctor.mjs'

const requireOk=(value,message)=>{ if(!value) throw Error(message) }
const json=path=>JSON.parse(readFileSync(path,'utf8'))

function requireClosedLibrary(root){
  for(const suffix of ['-wal','-shm','-journal'])
    requireOk(!existsSync(join(root,'data/reading.sqlite'+suffix)),'Close DSH and finish SQLite recovery before switching')
}

export function preserveData(current,stage){
  requireClosedLibrary(current)
  for(const file of ['reading.sqlite','dashboard.html','state.json','reader-cooldown.json']){
    const old=join(current,'data',file)
    if(existsSync(old))copyFileSync(old,join(stage,'data',file))
  }
  // An old runtime check must never certify a newly activated installation.
  const previous=join(current,'data/runtime.local.json')
  if(existsSync(previous)){
    let history
    try{history=json(previous).history}catch{}
    if(Array.isArray(history))writeFileSync(join(stage,'data/runtime.local.json'),JSON.stringify({history}))
  }
}

export function stageRestore(root,dir,stage){
  const pin=json(join(dir,'data/install.json'))
  requireOk(digest(dir)===pin.digest,'Invalid release')
  for(const d of ['research','mcp','data/models'])mkdirSync(join(stage,d),{recursive:true,mode:0o700})
  for(const f of [...files.map(n=>'research/'+n),'research/package.json','mcp/arxiv-mcp.mjs',
    'data/catalog.local.json','data/install.json','data/vectors.npz',...modelNames.map(n=>'data/models/'+n)]){
    if(existsSync(join(dir,f)))copyFileSync(join(dir,f),join(stage,f))
  }
  requireOk(digest(stage)===pin.digest,'Release copy differs')
  preserveData(root,stage)
}

// Keep code, dependency expectations and directory metadata in one rollback unit.
export function switchRelease(profile, source, backup) {
  const root=join(profile,'local-research')
  requireOk(!existsSync(backup),'Backup path occupied')
  renameSync(root,backup)
  try { renameSync(source,root) }
  catch(e){renameSync(backup,root);throw e}
}
function main(){
  const {values:v}=parseArgs({options:{profile:{type:'string'},runtime:{type:'string'},
    catalog:{type:'string'},apply:{type:'boolean'},restore:{type:'string'},python:{type:'string'},assets:{type:'string'}}})
  const profile=realpathSync.native(v.profile)
  const root=join(profile,'local-research')
  const pin=json(join(root,'data/install.json'))
  requireOk(pin.digest===digest(root),'Current install was modified')
  const {checks,versionChanged}=diagnose(profile,v.runtime)
  const failed=Object.keys(checks).filter(k=>k!=='currentSource'&&!checks[k])
  requireOk(!failed.length,'Disk checks failed: '+failed.join(', '))
  if(versionChanged)console.warn('DSH version differs from tested baseline. Verify live interfaces after restart.')
  const backup=join(profile,'research-release-'+Date.now())
  const staged=join(profile,'research-staging-'+Date.now())
  requireClosedLibrary(root)
  if(v.restore){
    requireOk(/^research-release-\d+$/.test(v.restore),'Invalid release directory')
    const dir=join(profile,v.restore)
    requireOk(realpathSync.native(dir)===dir && digest(dir)===json(join(dir,'data/install.json')).digest,'Invalid release')
    if(v.apply){
      requireOk(!existsSync(staged),'Staging path occupied')
      stageRestore(root,dir,staged)
      switchRelease(profile,staged,backup)
    }
  }else{
    const assets=resolve(v.assets??(v.catalog?'.research':join(root,'data')))
    const catalog=resolve(v.catalog??join(assets,'catalog.local.json'))
    const python=realpathSync.native(v.python??pin.python)
    verifyModel(join(assets,'models'))
    const info=JSON.parse(execFileSync(python,['-I','-B','-c',
      'import numpy as np, sys, tokenizers, onnxruntime, pymupdf, rapidocr, PIL, json, defusedxml.ElementTree; z=np.load(sys.argv[1],allow_pickle=False); print(json.dumps([str(z["catalog"]),z["vectors"].shape]))',
      join(assets,'vectors.npz')],{encoding:'utf8',windowsHide:true,timeout:30000}))
    const next=json(catalog), previous=json(join(root,'data/catalog.local.json'))
    requireOk(info[0]===assetHash(catalog).toString('hex') && info[1][0]===next.items.length && info[1][1]===384,'Rebuild catalog vectors')
    requireOk(makeIndex(next.items).size>=makeIndex(previous.items).size && next.items.length>=previous.items.length*0.8,'Catalog coverage regressed')
    if(checks.currentSource&&python===pin.python&&assets===join(root,'data')&&catalog===join(assets,'catalog.local.json')&&
      readFileSync(join(root,'research/package.json')).equals(readFileSync(new URL('./package.json',import.meta.url)))){
      console.log('Already current. No release created.')
      return
    }
    if(v.apply){
      requireOk(!existsSync(staged),'Staging path occupied')
      for (const dir of ['data','research','mcp']) mkdirSync(join(staged,dir),{recursive:true,mode:0o700})
      for (const file of [...files.map(f=>'research/'+f),'mcp/arxiv-mcp.mjs','research/package.json'])
        copyFileSync(new URL('../'+file,import.meta.url),join(staged,file))
      copyFileSync(catalog,join(staged,'data/catalog.local.json'))
      mkdirSync(join(staged,'data/models'))
      for(const file of ['vectors.npz',...modelNames.map(n=>'models/'+n)])
        copyFileSync(join(assets,file),join(staged,'data',file))
      preserveData(root,staged)
      writeFileSync(join(staged,'data/install.json'),JSON.stringify({...pin,python,digest:digest(staged)}))
      switchRelease(profile,staged,backup)
    }
  }
  console.log(v.apply?'Previous release: '+backup:'Update checked. No changes.')
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  try{main()}catch(e){console.error(e.message.split('\n')[0]);process.exitCode=1}
}
