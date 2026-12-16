import { spawn } from 'node:child_process'
import { readFileSync,existsSync } from 'node:fs'
import { join,isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

// A private pipe, no listening port, shell, user scripts or remote inference.
export function worker(root, python) {
  if (!python && existsSync(join(root,'install.json')))
    python=JSON.parse(readFileSync(join(root,'install.json'),'utf8')).python
  if (!python || !isAbsolute(python) || !existsSync(python) || !existsSync(join(root,'vectors.npz'))) return null
  const waiting=new Map()
  let child, idle, serial=0, lastError=null
  function dispatch() {
    const next=waiting.values().next().value
    if(next)next.send()
    else idle=setTimeout(()=>stop(),120000)
  }
  function stop(error=Error('Local worker stopped')) {
    clearTimeout(idle)
    const old=child
    child=null
    old?.kill()
    for(const entry of waiting.values())entry.done(error)
    waiting.clear()
  }
  function start(){
    const env={}
    for(const key of ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','TEMP','TMP','LANG'])
      if(process.env[key])env[key]=process.env[key]
    const p=spawn(python,['-I','-B','-X','utf8',fileURLToPath(new URL('./local.py',import.meta.url)),root],
      {env,windowsHide:true,stdio:['pipe','pipe','ignore']})
    child=p
    const failed=()=>{if(p===child)stop(Error('Local Python process failed'))}
    p.on('error',failed)
    p.once('exit',failed)
    p.stdin.on('error',failed)
    createInterface({input:p.stdout}).on('line',line=>{
      if(child!==p || !line.startsWith('{'))return
      let msg
      try{msg=JSON.parse(line)}catch{return}
      const entry=waiting.get(msg.id)
      if(!entry)return
      waiting.delete(msg.id)
      entry.done(msg.error?Error('Local processor: '+msg.error):null,msg.value)
      dispatch()
    })
  }
  function call(op,args,signal,timeout=25000){
    return new Promise((resolve,reject)=>{
      signal?.throwIfAborted()
      if(waiting.size>=6)throw Error('Local worker busy')
      clearTimeout(idle)
      if(!child)start()
      const id=++serial
      let sent=false
      const cancel=()=>{
        // An active native call may finish, but cancelled queued writes must never start.
        if(!sent){ waiting.delete(id);clearTimeout(timer) }
        reject(signal.reason)
      }
      const timer=setTimeout(()=>{
        const error=Error('Local processor timeout')
        if(sent)return stop(error)
        const entry=waiting.get(id)
        waiting.delete(id)
        entry.done(error)
      },timeout)
      signal?.addEventListener('abort',cancel,{once:true})
      waiting.set(id,{send(){
        sent=true
        child.stdin.write(JSON.stringify({...args,id,op})+'\n')
      },done(err,value){
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
        lastError=err?.message??null
        if(err)reject(err)
        else resolve(value)
      }})
      if(waiting.size===1)dispatch()
    })
  }
  return {call,stop,state:()=>({running:!!child,pending:waiting.size,lastError})}
}
