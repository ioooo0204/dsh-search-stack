// Headless browser integration check with synthetic responses only.
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {dependencies} from './deps.mjs'

const [profile]=process.argv.slice(2)
if(!profile)throw Error('Expected desktop profile')
const {createReader}=await import(pathToFileURL(resolve(profile,'local-research/research/reader.mjs')))
const url='https://react.dev/integration-fixture'
const script='https://react.dev/content.js'
const requests=[]
const get=async target=>{
  requests.push(target)
  const js=target===script
  const body=js?'document.querySelector("main").textContent="Rendered documentation. ".repeat(12)':
    '<html><body><main></main><script src="/content.js"></script><img src="https://example.org/image"><script src="https://example.org/no.js"></script></body></html>'
  return {url:target,type:js?'application/javascript':'text/html',bytes:Buffer.from(body),text:()=>body}
}
const read=createReader(dependencies(profile),get)
assert.equal((await read({url})).sparse,true)
assert.deepEqual(requests,[url])
const result=await read({url,render:true})
assert.equal(result.format,'rendered')
assert.match(result.content,/Rendered documentation/)
assert.deepEqual(requests,[url,url,script])
await assert.rejects(read({url:'https://example.org/test',render:true}),/not enabled/)
assert.equal(requests.length,4)
console.log('Installed headless reader: static shell, same-origin script, third-party exclusion and origin restriction passed')
