import {service} from './service.mjs'
import {join} from 'node:path'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

const cases=[
  ['Rust 所有权','ownership'],['Rust 生命周期','lifetime'],['Rust 借用','borrowing'],
  ['React 状态管理','managing state'],['React 副作用','effect'],
  ['Go 并发','concurr|goroutine|channel'],['Node.js 文件系统','^file system$'],
  ['PostgreSQL 窗口函数','window functions'],['PostgreSQL 外键','foreign keys'],
  ['JavaScript 闭包','closure'],['JavaScript 原型链','prototype'],
  ['Vue 计算属性','computed properties'],['Vue 侦听器','watchers'],
  ['TypeScript 泛型','generic'],['CSS 弹性布局','flexbox|弹性盒'],
  ['Python 生成器','生成器|generator'],['Python 上下文管理器','contextlib|上下文管理器'],
  ['Kubernetes 容器','容器|container'],['Git 合并冲突','合并|merge'],
  ['SQLite 外键','foreign key'],['Docker 镜像','image'],
  ['Rust 所有権','ownership'],['Rust ライフタイム','lifetime'],
  ['React 状態管理','managing state'],['Node.js ファイルシステム','^file system$'],
  ['JavaScript クロージャ','closure'],['PostgreSQL 外部キー','foreign keys'],
  ['Vue 算出プロパティ','computed properties|算出プロパティ'],['TypeScript ジェネリクス','generic'],
  ['CSS フレックスボックス','flexbox|フレックスボックス']
]
const extra=[
  ['Rust 迭代器','iterator'],['Rust 模式匹配','pattern matching|patterns'],
  ['JavaScript 作用域','scope'],['TypeScript 类型推断','type inference'],
  ['Node.js 子进程','child process'],['PostgreSQL 触发器','trigger'],
  ['Vue 表单','form|表单'],['React 组件','component|组件'],
  ['Rust 構造体','struct'],['Node.js バッファ','buffer'],
  ['JavaScript 継承','inheritance'],['Vue コンポーネント','component|コンポーネント']
]
const [profile,label,assets,mode,live]=process.argv.slice(2)
const suite=mode==='--extra'?extra:cases
if(!profile||!/^[-a-z0-9]+$/.test(label))throw Error('Expected profile and label')
const data=join(profile,'local-research/data')
const root=assets??data
const python=JSON.parse(await readFile(join(data,'install.json'),'utf8')).python
await mkdir('.research',{recursive:true})
for(const semantic of [false,true]){
  const api=await service({root:semantic?root:'.research/language-only',python:semantic?python:undefined,stateDir:null,profile,catalog:join(root,'catalog.local.json')})
  const rows=[]
  try{
    assert.equal(api.stats().catalogAligned,semantic)
    for(const [query,target] of suite){
      const out=await api.search({query,engines:['docs'],maxResults:3,noCache:true})
      assert.ok(['ok','empty','filtered'].includes(out.outcome))
      const match=new RegExp(target,'i')
      const rank=out.sources.findIndex(r=>match.test(r.title)&&!/pydoc/i.test(r.title)&&!r.url.includes('/extras/web-components'))+1
      rows.push({query,rank,first:out.sources[0]?.url,matched:out.sources[rank-1]?.url})
      if(semantic&&live==='--public'&&out.sources.length){
        const row=rows.at(-1)
        try{
          const page=await api.read({url:row.first,length:100000},AbortSignal.timeout(8000))
          row.read={ok:page.content.length>=120&&match.test(page.content)&&row.rank===1,digest:page.digest,total:page.total}
        }catch(e){row.read={ok:false,status:e.status??e.name}}
      }
      if(!rank)console.log(query,out.sources[0]?.title.slice(0,40))
    }
    assert.equal(api.stats().fallbacks.retrieval,0)
    console.log(semantic?'semantic':'lexical',rows.filter(r=>r.rank).length,'/',rows.length)
    await writeFile('.research/'+label+'-'+(semantic?'semantic':'lexical')+'.json',JSON.stringify(rows,null,2)+'\n')
  }finally{api.close()}
}
