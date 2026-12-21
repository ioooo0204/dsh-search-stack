import {dependencies} from './deps.mjs'
import {extract} from './reader.mjs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

const profile=process.argv[2]
const {load}=await dependencies(profile)('cheerio')
const old=(await import(pathToFileURL(join(profile,'local-research/research/reader.mjs')))).extract
const cases=[
  ['main','<article>Teaser</article><main>Primary text</main>','Primary text'],
  ['articles','<article>Page 1</article><article>Page 2</article>','Page 2'],
  ['alt','<figure><img alt="Measured 1.2 V"><figcaption>Curve</figcaption></figure>','Measured 1.2 V'],
  ['svg','<title>Page</title><svg role="img"><title>Power 15 W</title></svg>','Power 15 W'],
  ['math','<math alttext="a^2+b^2"><mi>a</mi><mn>2</mn></math>','a^2+b^2'],
  ['tex','<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math>','x^2','xx^2'],
  ['definition','<dl><dt>Unit</dt><dd>Volt</dd></dl>',/Unit\s+Volt/],
  ['hidden','<main>safe<div hidden>bad</div><script>bad</script><p aria-hidden="true">bad</p></main>','safe','bad'],
  ['preserve','<pre>if ok:\n    work()</pre>','if ok:\n    work()'],
  ['role','<div role="main">Result</div><footer>bad</footer>','Result','bad'],
  ['url','<a href="/doc">Doc</a><a href="/secret?key=x">private</a>','https://example.org/doc','key=x'],
  ['escaped','<img alt="&lt;b&gt;literal&lt;/b&gt;">','<b>literal</b>'],
  ['list','<ul><li>A</li><li>B</li></ul>',/A\s+B/],
  ['table','<table><tr><td>Length</td><td>12</td></tr></table>','Length | 12'],
  ['formula fallback','<math><mi>x</mi><annotation>bad</annotation></math>','x','bad'],
  ['empty alt','<main><img alt="" src="https://example.org/bad">ok</main>','ok','bad'],
  ['css','<main>visible<span style="display:none">bad</span></main>','visible','bad']
]
for(const [name,fn] of Object.entries({installed:old,candidate:extract})){
  const misses=[]
  for(const [id,html,expected,excluded] of cases){
    const {content}=fn(load,html,'https://example.org/')
    if(!(typeof expected==='string'?content.includes(expected):expected.test(content))||excluded&&content.includes(excluded))misses.push(id)
  }
  console.log(name,cases.length-misses.length,'/',cases.length,misses)
  if(name==='candidate')assert.deepEqual(misses,[])
}
