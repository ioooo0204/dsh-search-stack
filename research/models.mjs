import {createHash} from 'node:crypto'
import {readFileSync, existsSync, mkdirSync, writeFileSync, renameSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const base='https://modelscope.cn/models/Xenova/'
const assets=[
  ['onnx/model_quantized.onnx',118308185,'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'],
  ['tokenizer.json',17082730,'0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'],
  ['onnx/model_quantized.onnx',23143499,'e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe'],
  ['tokenizer.json',711396,'d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66'],
  ['onnx/model_quantized.onnx',34014426,'6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4']
]
export const modelHashes=assets.map(([, ,hash])=>hash)
export const modelNames=assets.map(([path],i)=>(i===4?'english-':i>=2?'cross-':'')+path.split('/').at(-1))
function check(data,size,hash){
  if(data.length!==size||createHash('sha256').update(data).digest('hex')!==hash) throw Error('Unexpected model revision or incomplete download')
}
export function verifyModel(dir) {
  assets.forEach(([,size,hash],i)=>check(readFileSync(join(dir,modelNames[i])),size,hash))
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
  const dir=resolve(process.argv[2]??'.research/models')
  mkdirSync(dir,{recursive:true})
  for(const [i,[path,size,hash]] of assets.entries()){
    const target=join(dir,modelNames[i])
    if(!existsSync(target)){
      const id=i===4?'bge-small-en-v1.5':i>=2?'ms-marco-MiniLM-L-6-v2':'multilingual-e5-small'
      const response=await fetch(base+id+'/resolve/master/'+path,{signal:AbortSignal.timeout(180000)})
      if(!response.ok) throw Error('Model HTTP '+response.status)
      const bytes=Buffer.from(await response.arrayBuffer())
      check(bytes,size,hash)
      writeFileSync(target+'.part',bytes)
      renameSync(target+'.part',target)
    }
    check(readFileSync(target),size,hash)
    console.log(modelNames[i],size,'verified')
  }
}
