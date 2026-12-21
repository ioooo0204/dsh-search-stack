// Offline maintenance for immutable models in historical releases only.
import {linkSync,lstatSync,readdirSync,readFileSync,realpathSync,renameSync,unlinkSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {assetHash,digest} from './audit.mjs'
import {modelHashes,modelNames} from './models.mjs'

function inspect(path,dir=false){
  const st=lstatSync(path,{bigint:true})
  if(!(dir?st.isDirectory():st.isFile())||realpathSync.native(path)!==path)
    throw Error('Expected ordinary release paths')
  return st
}

function verify(root,hashes){
  for(const path of [root,join(root,'data'),join(root,'data/models'),join(root,'research'),join(root,'mcp')])
    inspect(path,true)
  const pin=join(root,'data/install.json')
  inspect(pin)
  inspect(join(root,'data/vectors.npz'))
  const models=modelNames.map((name,i)=>{
    const path=join(root,'data/models',name)
    const st=inspect(path)
    if(assetHash(path).toString('hex')!==hashes[i])throw Error('Unexpected model')
    return {path,key:st.dev+':'+st.ino,links:Number(st.nlink),bytes:Number(st.size)}
  })
  if(JSON.parse(readFileSync(pin,'utf8')).digest!==digest(root))throw Error('Invalid release digest')
  return models
}

export function compact(profile,apply=false,hashes=modelHashes){
  const base=realpathSync.native(profile)
  const releases=readdirSync(base).filter(name=>/^research-release-\d{13}$/.test(name)).sort().reverse()
  const summary={backups:releases.length,verified:0,skipped:0,duplicates:0,bytes:0,applied:apply}
  if(releases.length<3)return summary
  const independent=[...verify(join(base,'local-research'),hashes),...verify(join(base,releases[0]),hashes)]
  if(independent.some(m=>m.links!==1))throw Error('Live and latest release must remain independent')
  const groups=modelNames.map(()=>new Map())
  const eligible=[]
  for(const name of releases.slice(1)){
    const root=join(base,name)
    let models
    try{models=verify(root,hashes)}catch{summary.skipped++;continue}
    eligible.push(root)
    summary.verified++
    models.forEach((m,i)=>{
      const group=groups[i]
      if(!group.has(m.key))group.set(m.key,[])
      group.get(m.key).push(m)
    })
  }
  for(const [i,group] of groups.entries()){
    // Never reuse a file with a link outside this set of validated historical releases.
    const sets=[...group.values()].filter(set=>set.length===set[0].links).sort((a,b)=>b.length-a.length)
    if(sets.length<2)continue
    const source=sets.shift()[0].path
    for(const set of sets){
      summary.bytes+=set[0].bytes
      summary.duplicates++
      if(!apply)continue
      for(const {path} of set){
        const temp=path+'.'+randomUUID()+'.link'
        inspect(source)
        inspect(path)
        linkSync(source,temp)
        try{
          if(assetHash(temp).toString('hex')!==hashes[i]||!assetHash(path).equals(assetHash(temp)))
            throw Error('Models changed during compaction')
          renameSync(temp,path)
        }catch(error){unlinkSync(temp);throw error}
      }
    }
  }
  if(apply)for(const root of eligible)verify(root,hashes)
  return summary
}

if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  const {values}=parseArgs({options:{profile:{type:'string'},apply:{type:'boolean'}}})
  console.log(JSON.stringify(compact(values.profile,values.apply)))
}
