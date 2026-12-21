import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync,statSync,readFileSync,rmSync,linkSync,realpathSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {assetHash,digest,files} from './audit.mjs'
import {modelNames} from './models.mjs'
import {compact} from './compact.mjs'
import {stageRestore} from './update.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
function fixture(t){
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'release-check-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const names=['local-research',...Array.from({length:4},(_,i)=>'research-release-'+(1700000000004-i))]
  const folders=names.map(name=>join(root,name))
  const model=(root,i=0)=>join(root,'data/models',modelNames[i])
  for(const dir of folders){
    for(const sub of ['data/models','research','mcp'])mkdirSync(join(dir,sub),{recursive:true})
    for(const file of [...files.map(f=>'research/'+f),'mcp/arxiv-mcp.mjs','data/catalog.local.json','data/vectors.npz','data/reading.sqlite'])
      writeFileSync(join(dir,file),dir)
    modelNames.forEach((name,i)=>writeFileSync(model(dir,i),name))
    writeFileSync(join(dir,'data/install.json'),JSON.stringify({digest:digest(dir)}))
  }
  return {root,folders,model,hashes:modelNames.map(sha)}
}

test('streaming fingerprints include trailing bytes and refresh after replacement',t=>{
  const {root}=fixture(t)
  const path=join(root,'bytes')
  for(const n of [0,524288,1048581]){
    const bytes=Buffer.alloc(n,42)
    writeFileSync(path,bytes)
    assert.equal(assetHash(path).toString('hex'),sha(bytes))
  }
})

test('historical model dedup is opt-in, idempotent and restores independent copies',t=>{
  const {root,folders,model,hashes}=fixture(t)
  const [live,latest,old,older]=folders
  const preview=compact(root,false,hashes)
  assert.equal(preview.duplicates,10)
  assert.equal(preview.bytes,2*modelNames.join('').length)
  assert.ok(folders.every(dir=>statSync(model(dir)).nlink===1))
  assert.deepEqual(compact(root,true,hashes),{...preview,applied:true})
  assert.equal(compact(root,false,hashes).bytes,0)
  for(const dir of folders){
    assert.equal(statSync(model(dir)).nlink,[live,latest].includes(dir)?1:3)
    assert.equal(readFileSync(join(dir,'data/reading.sqlite'),'utf8'),dir)
  }
  const staged=join(root,'staged')
  stageRestore(live,old,staged)
  assert.equal(statSync(model(staged)).nlink,1)
  assert.equal(readFileSync(join(staged,'data/reading.sqlite'),'utf8'),live)
  assert.equal(digest(old),digest(staged))
  assert.equal(statSync(model(older)).nlink,3)
})

test('foreign links, unpinned releases, junctions and tampering are excluded',t=>{
  const {root,folders,model,hashes}=fixture(t)
  const [live,latest,old,older,invalid]=folders
  linkSync(model(old),join(root,'foreign'))
  symlinkSync(live,join(root,'research-release-1700000000000'),'junction')
  writeFileSync(model(invalid),'wrong')
  const out=compact(root,true,hashes)
  assert.equal(out.skipped,2)
  assert.equal(out.duplicates,4)
  assert.equal(statSync(model(older)).nlink,1)
  assert.equal(statSync(model(old)).nlink,2)
  writeFileSync(model(latest),'changed')
  assert.throws(()=>compact(root,true,hashes),/Unexpected model/)
})
