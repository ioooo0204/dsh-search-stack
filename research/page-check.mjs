import {createReader} from './reader.mjs'
import {dependencies} from './deps.mjs'
import {mkdirSync,writeFileSync} from 'node:fs'

const cases=[
  ['https://example.com/','documentation examples'],
  ['https://www.rfc-editor.org/rfc/rfc9110.html','semantics'],
  ['https://docs.python.org/3/tutorial/controlflow.html','for statement'],
  ['https://git-scm.com/docs/git-status','working tree'],
  ['https://kubernetes.io/docs/concepts/overview/','cluster'],
  ['https://www.postgresql.org/docs/current/tutorial.html','relational'],
  ['https://developer.mozilla.org/en-US/docs/Web/HTTP','protocol'],
  ['https://doc.rust-lang.org/book/ch01-00-getting-started.html','install'],
  ['https://www.typescriptlang.org/docs/handbook/2/objects.html','properties'],
  ['https://nodejs.org/api/path.html','windows'],
  ['https://react.dev/learn','component'],
  ['https://numpy.org/doc/stable/user/absolute_beginners.html','array'],
  ['https://pandas.pydata.org/docs/user_guide/10min.html','dataframe'],
  ['https://nginx.org/en/docs/beginners_guide.html','configuration'],
  ['https://docs.kernel.org/admin-guide/index.html','kernel'],
  ['https://www.w3.org/TR/WCAG22/','accessibility'],
  ['https://curl.se/docs/manpage.html','transfer'],
  ['https://cmake.org/cmake/help/latest/manual/cmake.1.html','build'],
  ['https://info.arxiv.org/help/api/basics.html','query'],
  ['https://vuejs.org/guide/essentials/reactivity-fundamentals.html','reactive']
]
if(process.argv[2]!=='--public')throw Error('Explicit --public required for 20 fixed URLs')
const read=createReader(dependencies(process.argv[3]))
mkdirSync('.research',{recursive:true})
const rows=[]
for(const [url,term] of cases){
  const start=Date.now()
  try{
    const result=await read({url,length:100000},AbortSignal.timeout(8000))
    const ok=result.content.length>=120 && result.content.toLowerCase().includes(term)
    rows.push({url,ok,ms:Date.now()-start,total:result.total})
  } catch(e) { rows.push({url,ok:false,ms:Date.now()-start,status:e.status??e.name}) }
  console.log(new URL(url).hostname,rows.at(-1).ok)
  writeFileSync('.research/pages.local.json',JSON.stringify(rows,null,2))
}
