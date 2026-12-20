import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const suite=JSON.parse(readFileSync(new URL('../docs/benchmark/search-cases.json',import.meta.url))).search
const observed=JSON.parse(readFileSync(process.argv[2],'utf8'))
const rows=suite.map(({id,query,lang})=>{
  const matches=observed.filter(row=>row.id===id)
  if(matches.length!==1)throw Error('Missing or duplicate case')
  const {hit,ms,sources,route}=matches[0]
  if(!Number.isSafeInteger(ms)||ms<0||!Number.isInteger(hit)||!Number.isInteger(sources)||hit<0||hit>sources||sources>3||
    typeof route!=='string'||!route.split(', ').every(t=>/^(docs|mwmbl|bingcn|so360)=(nonempty|empty|blocked|error|cooldown|timeout)$/.test(t)))
    throw Error('Invalid observation')
  return {id,query,lang,hit,ms,sources,route}
})
const output=resolve(process.argv[3]??'.research/report.html')
if(!process.argv[3])mkdirSync('.research',{recursive:true})
writeFileSync(output,`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline'">
<title>DSH | 公开题检索观测</title>
<style>
*{box-sizing:border-box}body{background:#f2f5f2;color:#173837;font:15px/1.55 system-ui;margin:4vw auto;padding:0 4vw;max-width:1260px}
h1{font-size:clamp(27px,4vw,44px);margin:10px 0 0}small{letter-spacing:2px;color:#12685f}p{color:#486565}
section{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:26px 0}article,main{border:1px solid #d8e4df;border-radius:14px;padding:22px;background:white}
article:first-child{background:#134e49;color:white}strong{display:block;font-size:29px;font-weight:600;font-variant-numeric:tabular-nums}
nav{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;align-items:center}select,input{border:1px solid #c5d8d0;border-radius:8px;padding:9px 14px;color:inherit;background:white;font:inherit}
input[type=search]{flex:1;min-width:180px}label{padding:6px}main{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;min-width:700px}
td,th{padding:13px 9px;border-bottom:1px solid #e4eae7}td:nth-child(2){width:43%}td:nth-child(4){font-size:13px;color:#51716d}td:nth-child(5){width:130px;text-align:right;font-variant-numeric:tabular-nums}
tr.miss td:nth-child(3){color:#ac4f15}td:nth-child(3){color:#087662;font-weight:600}i{display:block;margin:5px 0 0 auto;background:#54ac95;border-radius:8px;height:5px}
@media(max-width:760px){section{grid-template-columns:1fr 1fr}article,main{padding:12px}}
</style>
<small>LOCAL RESEARCH / DSH 0.3.0-rc.2</small><h1>技术检索 · 逐题观测</h1>
<p>默认路由，每题最多 3 条。按指定原文 URL 判断命中，不代表正文质量。单次开发题观测，计时涵盖检索调用，不含生成答案和费用核验。</p>
<section id="cards"></section>
<nav><select id="lang" aria-label="语言"><option value="">全部语言</option><option value="zh">中文</option><option value="en">英文</option><option value="ja">日文</option></select>
<select id="route" aria-label="路由"><option value="">全部路径</option><option value="local">仅本地</option><option value="net">含外部来源</option></select>
<input type="search" id="query" placeholder="筛选题目" aria-label="筛选题目"><label><input type="checkbox" id="miss">仅看未命中</label></nav>
<main><table><thead><tr><th>语言</th><th>查询</th><th>原文排名</th><th>来源状态</th><th>耗时</th></tr></thead><tbody id="list"></tbody></table></main>
<p>本地为官方文档目录或编号直达。非空不一定命中，冷却期不发新请求。旧版与新版的路由、索引、时段不同。</p>
<script>
const data=${JSON.stringify(rows).replaceAll('<','\\u003c')};
const el=id=>document.getElementById(id)
const labels={zh:'中文',en:'英文',ja:'日文',nonempty:'有结果',empty:'空',blocked:'已拦截',cooldown:'冷却',error:'错误',timeout:'超时',docs:'本地',so360:'360',mwmbl:'Mwmbl'}
const local=r=>r.route.startsWith('docs=')&&!r.route.includes(',')
function draw(){
 const a=data.filter(r=>(!el('lang').value||r.lang===el('lang').value)&&(!el('miss').checked||!r.hit)&&
  (!el('route').value||local(r)===(el('route').value==='local'))&&r.query.toLowerCase().includes(el('query').value.toLowerCase()))
 const times=a.map(r=>r.ms).sort((x,y)=>x-y),n=a.length
 el('cards').replaceChildren()
 for(const [label,value] of [['原文命中',a.filter(r=>r.hit).length+' / '+n],['非空',a.filter(r=>r.sources).length+' / '+n],['仅本地',a.filter(local).length+' / '+n],['耗时中位数',n?(times[Math.floor(n/2)]+times[Math.ceil(n/2)-1])/2+' ms':'—']]){
  const card=document.createElement('article'),num=document.createElement('strong'); card.textContent=label;num.textContent=value;card.append(num);el('cards').append(card)
 }
 el('list').replaceChildren()
 for(const r of a){
  const tr=el('list').insertRow();if(!r.hit)tr.className='miss'
  for(const val of [labels[r.lang],r.query,r.hit?'第 '+r.hit+' 条':r.sources?'未命中':'空结果',r.route.split(', ').map(t=>t.split('=').map(k=>labels[k]).join(' · ')).join(' / '),r.ms+' ms'])tr.insertCell().textContent=val
  const bar=document.createElement('i');bar.style.width=Math.max(1,r.ms/Math.max(1,...times)*100)+'%';tr.lastChild.append(bar)
 }
}
document.querySelector('nav').addEventListener('input',draw);draw()
</script></html>`)
console.log(output)
