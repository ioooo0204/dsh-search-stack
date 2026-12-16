import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, copyFileSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { files, digest } from './audit.mjs'
import { diagnose } from '../verify/doctor.mjs'
import { makeIndex } from './rank.mjs'

const repo = fileURLToPath(new URL('../',import.meta.url))
const read = file => readFileSync(file,'utf8')
const requireOk = (ok, message) => { if(!ok) throw Error(message) }

export function migrate(source, parse) {
  const original=parse(source)
  const items=structuredClone(original)
  const row=id=>{
    const matches=items.filter(r=>r.id===id)
    requireOk(matches.length===1,'Unexpected entry: '+id)
    return matches[0]
  }
  const web=row('web').config
  requireOk(web.searchProvider==='ddg' && web.fetchProvider==='http','Expected the audited legacy web pins')
  requireOk(!row('web-search-free').disabled && row('tool-web').disabled===false,'Unexpected plugin state')
  for (const id of ['web-search-deepseek','web-deepseek-api']) requireOk(row(id).disabled===true,'Hosted providers must be off')
  for (const id of ['web-fetch-playwright','dsh-failover-search']) {
    if(items.some(r=>r.id===id)) requireOk(row(id).disabled===true,'Unexpected additional provider')
  }
  requireOk(!source.includes('local-research'),'Local Research already configured')
  web.searchProvider=web.fetchProvider='local-research'
  row('web-search-free').disabled=true
  const overlay='\n- insert:\n    - id: local-research\n      name: ./local-research/research/plugin.mjs\n'
  items.push(...parse(overlay))
  const updated=source.replace(/^(    searchProvider: )ddg(\r?)$/m,'$1local-research$2')
    .replace(/^(    fetchProvider: )http(\r?)$/m,'$1local-research$2')
    .replace(/^(- id: web-search-free\r?\n)/m,'$1  disabled: true\n')+overlay
  requireOk(isDeepStrictEqual(items,parse(updated)),'Unrelated configuration drift')
  return updated
}

export function standaloneOverlay(source,YAML,overlay){
  const doc=YAML.parseDocument(source)
  requireOk(!doc.errors.length,'Invalid YAML')
  if(!doc.contents)doc.contents=doc.createNode([])
  const rows=doc.toJS()
  requireOk(Array.isArray(rows) && !source.includes('local-research'),'Unexpected existing configuration')
  const entries=YAML.parse(overlay)
  for(const entry of entries){
    const matches=entry.id?rows.filter(r=>r.id===entry.id):[]
    requireOk(matches.length<=1,'Duplicate provider')
    if(!matches.length){doc.add(entry);continue}
    const i=rows.indexOf(matches[0])
    if(entry.config){
      for(const [k,v] of Object.entries(entry.config))doc.setIn([i,'config',k],v)
    }else doc.setIn([i,'disabled'],entry.disabled)
  }
  const output=doc.toString()
  requireOk(isDeepStrictEqual(doc.toJS(),YAML.parse(output)),'Overlay mismatch')
  return output
}

function main() {
  const {values:v}=parseArgs({options:{profile:{type:'string'},runtime:{type:'string'},
    apply:{type:'boolean'},rollback:{type:'string'},catalog:{type:'string'}}})
  const profile=realpathSync.native(v.profile)
  const yaml=join(profile,'cordis.patch.yml')
  const root=join(profile,'local-research')
  const commit = text => {
    const temp=join(profile,'.research-'+randomUUID()+'.yml')
    writeFileSync(temp,text,{flag:'wx',mode:0o600})
    renameSync(temp,yaml)
  }
  if(v.rollback){
    const backup=realpathSync.native(v.rollback)
    requireOk(dirname(backup)===profile && /^research-backup-\d+$/.test(backup.slice(profile.length+1)), 'Invalid backup')
    const original=read(join(backup,'cordis.patch.yml'))
    requireOk(read(yaml)===read(join(backup,'installed.yml')),'Profile has changed, merge backup manually')
    if(v.apply){
      commit(original)
      renameSync(root,join(backup,'retired'))
    }
    console.log(v.apply?'Restored original configuration':'Rollback checked')
    return
  }
  requireOk(!existsSync(root),'Installation already exists')
  const standalone=!JSON.parse(read(join(profile,'package.json'))).dependencies?.['dsh-union-search']
  requireOk(diagnose(profile,v.runtime,{standalone}).ok,'Baseline disk checks failed')
  const req=createRequire(resolve(v.runtime,'package.json'))
  const YAML=req('yaml')
  const parse=text=>{
    const doc=YAML.parseDocument(text)
    requireOk(!doc.errors.length,'Invalid YAML')
    return doc.toJS()
  }
  const original=existsSync(yaml)?read(yaml):'[]\n'
  const updated=standalone?standaloneOverlay(original,YAML,read(join(repo,'research/overlay.yml'))):migrate(original,parse)
  const catalog=resolve(v.catalog??'catalog.local.json')
  const data=JSON.parse(read(catalog))
  requireOk(makeIndex(data.items).size>=5,'Insufficient documentation index')
  const expected=JSON.parse(read(join(repo,'research/package.json'))).dependencies
  for(const [name,version] of Object.entries(expected)){
    const pkg=JSON.parse(read(join(profile,'node_modules',name,'package.json')))
    requireOk(pkg.name===name && pkg.version===version,'Unexpected dependency: '+name)
  }
  if(!v.apply){ console.log('Preflight passed. No changes.');return }
  const backup=join(profile,'research-backup-'+Date.now())
  mkdirSync(backup,{mode:0o700})
  writeFileSync(join(backup,'cordis.patch.yml'),original,{flag:'wx',mode:0o600})
  writeFileSync(join(backup,'installed.yml'),updated,{flag:'wx',mode:0o600})
  const staging=join(backup,'staged')
  for(const d of ['research','mcp','data']) mkdirSync(join(staging,d),{recursive:true,mode:0o700})
  for(const f of [...files.map(n=>'research/'+n),'mcp/arxiv-mcp.mjs','research/package.json'])
    copyFileSync(join(repo,f),join(staging,f))
  copyFileSync(catalog,join(staging,'data/catalog.local.json'))
  const host=JSON.parse(read(join(v.runtime,'node_modules/@deepseek-ai/dsh-web/package.json'))).version
  const pin={digest:digest(staging),host,dependencies:expected}
  writeFileSync(join(staging,'data/install.json'),JSON.stringify(pin))
  requireOk((existsSync(yaml)?read(yaml):'[]\n')===original,'Concurrent edit, aborted')
  renameSync(staging,root)
  try {commit(updated)} catch(e){renameSync(root,staging);throw e}
  console.log('Installed. Backup',backup)
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  try{main()} catch(e){console.error(e.message.split('\n')[0]);process.exitCode=1}
}
