import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer,get} from 'node:http'
import {once} from 'node:events'
import {pinnedConnection} from './network.mjs'
import {createReader} from './reader.mjs'
import {withReferenceLinks} from './catalog.mjs'
import {makeIndex,analyze,lookupDocs,rank} from './rank.mjs'

const ipv4=address=>({address,family:4})
test('DNS pinning checks every address before truncation and returns a stable snapshot',()=>{
  const records=['8.8.8.8','8.8.8.8','8.8.4.4','1.1.1.1','1.0.0.1'].map(ipv4)
  assert.throws(()=>pinnedConnection('example.com',[...records,ipv4('127.0.0.1')]),/blocked/)
  assert.throws(()=>pinnedConnection('example.com',[{address:'8.8.8.8',family:6}]),/blocked/)
  const {lookup}=pinnedConnection('example.com',records)
  records[0].address='127.0.0.1'
  lookup('example.com',{all:true},(e,ips)=>{
    assert.ifError(e)
    assert.deepEqual(ips.map(ip=>ip.address),['8.8.8.8','8.8.4.4','1.1.1.1'])
    ips[0].address='127.0.0.1'
  })
  lookup('example.com',{},(e,ip)=>{assert.ifError(e);assert.equal(ip,'8.8.8.8')})
  lookup('different.example.com',{all:true},e=>assert.match(e.message,/unexpected host/))
})

test('local TCP failover sends exactly one HTTP request even when it returns 429',async t=>{
  let calls=0
  const server=createServer((req,res)=>{calls++;res.writeHead(429);res.end()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const opts=pinnedConnection('example.com',[ipv4('8.8.8.8'),ipv4('8.8.4.4')])
  // Fixture uses a closed loopback address, then a listening one. No public DNS or HTTP.
  const res=await new Promise((resolve,reject)=>{
    get({host:'test.invalid',port:server.address().port,...opts,signal:AbortSignal.timeout(5000),
      lookup:(_name,options,callback)=>{
        assert.equal(options.all,true)
        callback(null,['127.0.0.2','127.0.0.1','127.0.0.3'].map(ipv4))
      }
    },resolve).on('error',reject)
  })
  assert.equal(res.statusCode,429)
  assert.equal(res.socket.autoSelectFamilyAttemptedAddresses.length,2)
  res.resume()
  await once(res,'end')
  assert.equal(calls,1)
})

test('transport metrics never expose requested URLs and distinguish failure from recovery',async()=>{
  const read=createReader(null,async url=>{
    if(url.endsWith('/failed'))throw Object.assign(Error('failure'),{phase:'tls'})
    return {url,bytes:Buffer.from('ok'),text:()=>'ok',type:'text/plain',attempts:2}
  })
  await assert.rejects(read({url:'https://example.com/failed'}))
  await read({url:'https://example.com/success'})
  assert.equal(read.stats().recovered,1)
  assert.equal(read.stats().failures.tls,1)
  assert.ok(!JSON.stringify(read.stats()).includes('example.com'))
})

test('curated links are idempotent, labeled and yield to a live index',()=>{
  const rows=withReferenceLinks([])
  assert.deepEqual(withReferenceLinks(rows),rows)
  const index=makeIndex(rows)
  for(const [term,slug] of [['外键','foreignkeys'],['全文检索','fts5'],['在线备份','backup'],['命令行','cli']]){
    const plan=analyze('SQLite '+term,index)
    const [first]=rank(plan,[['docs',lookupDocs(plan)]],3).sources
    assert.equal(first.url,'https://www.sqlite.org/'+slug+'.html')
    assert.equal(first.linkOnly,true)
    assert.match(first.snippet,/正文未验证/)
  }
  const live=[{...rows[0],linkOnly:false}]
  assert.deepEqual(withReferenceLinks(live),live)
})
