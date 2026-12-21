const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function dashboard(info) {
  const labels={blocked:'被拒绝',timeout:'超时',error:'连接或解析错误',empty:'无结果',nonempty:'有结果'}
  const recent=info.recent
  const reader=info.reader
  const n=v=>Number.isFinite(v)?v.toLocaleString('zh-CN'):'—'
  const status=!info.local?'未配置':info.local.lastError?'上次调用失败':!info.catalogAligned?'索引未对齐':
    info.local.running?'运行中':'待命'
  const rows=info.engines.map(m=>{
    const rate=Math.round(100*m.nonempty/m.attempts)||0
    return `<tr><th>${escape(m.name)}</th><td>${m.attempts}</td><td>${m.nonempty}</td><td>${m.empty}</td><td>${m.errors}</td>
      <td><meter value="${rate}" max="100"></meter> ${rate}%</td><td>${m.averageMs} ms</td>
      <td>${m.cooldownSeconds?'暂停 '+n(m.cooldownSeconds)+' 秒 · ':''}${escape(Object.hasOwn(labels,m.last)?labels[m.last]:'待采样')}</td></tr>`
  }).join('')
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
  <title>DSH · 本地检索</title><style>
  body{background:#f4f6f4;color:#173b38;font:15px system-ui;margin:6vw auto;padding:0 4vw;max-width:1080px}
  small{color:#447570;letter-spacing:2px}h1{margin:10px 0 30px}section{display:flex;gap:12px;margin:22px 0}
  article,main{background:white;border:1px solid #dce6e4;border-radius:12px;padding:1.4em;flex:1;overflow:auto}
  strong{display:block;font-size:2rem;font-variant-numeric:tabular-nums}table{border-collapse:collapse;width:100%;white-space:nowrap;text-align:left}
  th,td{padding:14px 10px;border-bottom:1px solid #edf0ef}meter{accent-color:teal;width:72px}p{line-height:1.7;color:#58726c}
  h2{font-size:1.1rem;margin-top:28px}section{flex-wrap:wrap}article{min-width:140px}
  @media(max-width:600px){article{padding:10px}strong{font-size:1.4rem}section{gap:6px}}
  @media(prefers-color-scheme:dark){body{background:#112522;color:#e0f2ec}article,main{background:#18322e;border-color:#33544c}p,small{color:#a5cac2}td,th{border-color:#33544c}}
  </style><small>DSH / LOCAL RESEARCH</small><h1>检索运行概览</h1>
  <section><article>查询次数<strong>${n(info.requests)}</strong></article><article>缓存命中<strong>${n(info.cacheHits)}</strong></article>
  <article>有效缓存<strong>${n(info.cached)}</strong></article></section>
  ${recent?.samples?`<h2>最近 ${n(recent.samples)} 次检索 · 排除缓存和合并请求</h2>
  <section><article>中位耗时<strong>${n(recent.p50)} ms</strong></article><article>P95 耗时<strong>${n(recent.p95)} ms</strong></article>
  <article>部分来源不可用<strong>${n(recent.partial)}</strong></article><article>全部不可用<strong>${n(recent.unavailable)}</strong></article></section>
  <p>来源均正常时，有结果 ${n(recent.ok)} 次，全部返回空 ${n(recent.empty)} 次，过滤后无可用链接 ${n(recent.filtered)} 次。</p>`:''}
  ${reader?`<h2>当前进程 · 本地模型${status}</h2>
  <p>目录 ${n(info.entries)} 条 · 语义召回降级 ${n(info.fallbacks?.retrieval)} 次 · 重排降级 ${n(info.fallbacks?.rerank)} 次</p>
  <p>读取 ${n(reader.reads)} 次 · 缓存命中 ${n(reader.hits)} 次 · 合并 ${n(reader.merged)} 次 · 下载失败 ${n(reader.failed)} 次 · 冷却中 ${n(reader.hostsCooling)} 个站点</p>
  <p>备用地址连接成功 ${n(reader.recovered)} 次。失败阶段分布为 DNS ${n(reader.failures?.dns)}、TCP ${n(reader.failures?.connect)}、TLS ${n(reader.failures?.tls)}、响应头 ${n(reader.failures?.headers)}、正文 ${n(reader.failures?.body)}、HTTP 状态或访问限制 ${n(reader.failures?.http)}、其他 ${n(reader.failures?.other)}。</p>`:''}
  <h2>来源明细</h2>
  <main><table><thead><tr><th>来源</th><th>调用</th><th>有结果</th><th>空</th><th>错误</th><th>非空比例</th><th>均耗时</th><th>最近状态</th></tr></thead>
  <tbody>${rows}</tbody></table>${rows?'':'等待首次查询'}</main>
  <p>生成于 ${new Date().toLocaleString('zh-CN')}。本地快照，仅含汇总数据。非空比例不代表原文命中率。来源不配置付费密钥，实际账单未核验。</p></html>`
}
