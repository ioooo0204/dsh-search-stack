import { readFileSync } from 'node:fs'
import { createSearch } from './search.mjs'
import { lookupDocs } from './rank.mjs'
import { urlKey } from '../docs/benchmark/common.mjs'

const catalog=JSON.parse(readFileSync(process.argv[2]??'catalog.local.json','utf8'))
const {search}=createSearch({items:catalog.items,drivers:{docs:lookupDocs}})
const suite=JSON.parse(readFileSync(new URL('../docs/benchmark/search-cases.json',import.meta.url))).search
// Additional smoke checks use exact URLs chosen before evaluation. Never imported by the provider.
const extra=[
  ['python-errors','Python 教程 异常处理 错误和异常','https://docs.python.org/zh-cn/3/tutorial/errors.html'],
  ['node-fs','Node.js File system fs promises','https://nodejs.org/api/fs.html'],
  ['ts-generics','TypeScript Generics type parameters','https://www.typescriptlang.org/docs/handbook/2/generics.html'],
  ['rust-structs','Rust defining and instantiating structs','https://doc.rust-lang.org/book/ch05-01-defining-structs.html'],
  ['vue-forms','Vue フォーム入力バインディング','https://ja.vuejs.org/guide/essentials/forms.html'],
  ['mdn-cookies','MDN HTTP Cookie の使用','https://developer.mozilla.org/ja/docs/Web/HTTP/Guides/Cookies'],
  ['k8s-services','Kubernetes Service 与网络','https://kubernetes.io/zh-cn/docs/concepts/services-networking/service/'],
  ['python-os','Python os 操作系统接口','https://docs.python.org/zh-cn/3/library/os.html']
].map(([id,query,url])=>({id,query,accept:[url]}))
const report=[]
for(const cases of [suite,extra]){
  const results=[]
  for(const {id,query,accept} of cases){
    const start=performance.now()
    const {sources}=await search({query,engines:['docs'],maxResults:3})
    const rank=1+sources.findIndex(r=>accept.map(urlKey).includes(urlKey(r.url)))
    results.push({id,rank,empty:!sources.length,ms:Math.round(performance.now()-start)})
  }
  report.push({scope:'local-catalog-only',builtAt:catalog.builtAt,cases:results.length,
    hitAt3:results.filter(r=>r.rank).length,empty:results.filter(r=>r.empty).length,
    misses:results.filter(r=>!r.rank).map(r=>r.id),results})
}
console.log(JSON.stringify(report,null,2))
