import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP, BlockList } from 'node:net'
import {createGunzip,createInflate,createBrotliDecompress} from 'node:zlib'
import {pipeline} from 'node:stream/promises'

// Each caller owns its cancellation. Stop shared work only after the last one leaves.
export function shared(queue,key,limit,signal,run){
  signal?.throwIfAborted()
  let task=queue.get(key)
  if(!task){
    if(queue.size>=limit)throw Error('Local queue full')
    const controller=new AbortController()
    task={controller,users:0}
    queue.set(key,task)
    task.promise=Promise.resolve().then(()=>run(controller.signal)).finally(()=>{
      if(queue.get(key)===task)queue.delete(key)
    })
  }
  task.users++
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason)
    signal?.addEventListener('abort',cancel,{once:true})
    task.promise.then(resolve,reject).finally(()=>signal?.removeEventListener('abort',cancel))
  }).finally(()=>{
    if(--task.users===0 && queue.get(key)===task){
      queue.delete(key)
      task.controller.abort()
    }
  })
}

export function decodeText(bytes,type){
  const declared=type.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]
  const meta=/html|xml/i.test(type)?bytes.subarray(0,2048).toString('latin1').match(/<(?:meta\b[^>]*?charset|\?xml\b[^>]*?encoding)\s*=\s*["']?([\w-]+)/i)?.[1]:null
  try{return new TextDecoder(declared||meta||'utf-8').decode(bytes)}
  catch{return bytes.toString('utf8')}
}

export async function readBody(res,limit,signal){
  const encoding=(res.headers['content-encoding']??'identity').trim().toLowerCase()
  const decoder=new Map([['gzip',createGunzip],['deflate',createInflate],['br',createBrotliDecompress]]).get(encoding)
  if(!decoder && encoding!=='identity'){res.destroy();throw Error('Unsupported encoding')}
  let n=0,wire=0
  const chunks=[]
  async function* bounded(source){
    for await(const part of source){
      if((wire+=part.length)>limit)throw Error('too large')
      yield part
    }
  }
  await pipeline(res,bounded,...(decoder?[decoder()]:[]),async source=>{
    for await(const part of source){
      if((n+=part.length)>limit)throw Error('too large')
      chunks.push(part)
    }
  },{signal})
  return Buffer.concat(chunks,n)
}

const reserved = new BlockList()
for (const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip, bits] = range.split('/')
  reserved.addSubnet(ip, Number(bits))
}
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
for (const [ip, bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])
  reserved.addSubnet(ip, bits, 'ipv6')

export function publicIP(ip) {
  return isIP(ip) === 4 ? !reserved.check(ip) :
    isIP(ip) === 6 && global6.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6')
}
export function cleanUrl(input) {
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password ||
    url.href.length > 4096 || !url.hostname.includes('.') || /(?:^|\.)(localhost|internal|local)\.?$/i.test(url.hostname) ||
    (isIP(url.hostname) && !publicIP(url.hostname))) throw Error('blocked URL')
  url.hash = ''
  return url
}

// Let Node advance only during TCP establishment. No replay after TLS or HTTP starts.
export function pinnedConnection(host,records){
  if(!records.length||records.some(({address,family})=>isIP(address)!==family||!publicIP(address)))
    throw Error('blocked address')
  const seen=new Set()
  const ips=[]
  for(const {address,family} of records){
    if(seen.has(address)||ips.filter(ip=>ip.family===family).length>=3)continue
    seen.add(address)
    ips.push({address,family})
  }
  return {
    agent:false,autoSelectFamily:true,autoSelectFamilyAttemptTimeout:450,
    lookup(name,opts,cb){
      if(name!==host)return cb(Error('unexpected host'))
      if(opts.all)return cb(null,ips.map(ip=>({...ip})))
      cb(null,ips[0].address,ips[0].family)
    }
  }
}

// Resolve once per hop. Pin the connection to checked addresses, retaining TLS SNI.
export async function request(input, signal, limit = 3_000_000, hops = 3) {
  const url = cleanUrl(input)
  signal.throwIfAborted()
  const ips = await new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason)
    signal.addEventListener('abort',cancel,{once:true})
    lookup(url.hostname,{all:true,order:'ipv4first'}).then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel))
  }).catch(error=>{
    if(signal.aborted)throw signal.reason
    throw Object.assign(error,{phase:'dns'})
  })
  const options=pinnedConnection(url.hostname,ips)
  signal.throwIfAborted()
  let attempts=0,phase='connect'
  const res = await new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http
    const req=transport.get(url, { signal, ...options,
      headers: { 'user-agent': 'DSH-Local-Research/1.0', accept: '*/*', 'accept-encoding': 'gzip, deflate, br' }
    }, resolve)
    const guard=setTimeout(()=>req.destroy(Object.assign(Error('Connection timeout'),{code:'ETIMEDOUT'})),8000)
    guard.unref()
    req.once('close',()=>clearTimeout(guard))
    req.once('socket',socket=>{
      socket.on('connectionAttempt',()=>attempts++)
      socket.once('connect',()=>{
        phase=url.protocol==='https:'?'tls':'headers'
        if(phase==='headers')clearTimeout(guard)
        attempts=socket.autoSelectFamilyAttemptedAddresses?.length||attempts
      })
      socket.once('secureConnect',()=>{clearTimeout(guard);phase='headers'})
    }).on('error',error=>reject(Object.assign(error,{phase})))
  })
  const status = res.statusCode
  const type = res.headers['content-type'] ?? ''
  if ([301,302,303,307,308].includes(status)) {
    res.destroy()
    const next = new URL(res.headers.location ?? '', url)
    if (!hops || next.origin !== url.origin || !res.headers.location)
      throw Object.assign(Error('blocked redirect'), { status:403 })
    return request(next, signal, limit, hops - 1)
  }
  if (status !== 200) {
    res.destroy()
    const retry = res.headers['retry-after']
    const wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
    throw Object.assign(Error('HTTP ' + status), { status, wait: Number.isFinite(wait) ? wait : 0 })
  }
  if (Number(res.headers['content-length']) > limit) { res.destroy(); throw Error('too large') }
  const bytes = await readBody(res,limit,signal).catch(error=>{throw Object.assign(error,{phase:'body'})})
  let decoded
  const text = () => decoded??=decodeText(bytes,type)
  if (/html/i.test(type) && /<title[^>]*>[^<]*(?:captcha|just a moment|access denied|安全验证|验证中心|sign in|人机验证)/i.test(text().slice(0, 32768)))
    throw Object.assign(Error('challenge'), { status: 403 })
  return { bytes, type, url: url.href, text, attempts:Math.max(1,attempts), fetchedAt:new Date().toISOString() }
}
