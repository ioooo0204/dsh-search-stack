const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function dashboard(info) {
  const rows=info.engines.map(m=>{
    const rate=Math.round(100*m.nonempty/m.attempts)||0
    return `<tr><th>${escape(m.name)}</th><td>${m.attempts}</td><td>${m.nonempty}</td><td>${m.empty}</td><td>${m.errors}</td>
      <td><meter value="${rate}" max="100"></meter> ${rate}%</td><td>${m.averageMs} ms</td>
      <td>${m.cooldownSeconds?'暂停 '+m.cooldownSeconds+' 秒':escape(m.last)}</td></tr>`
  }).join('')
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
  <title>DSH · 本地检索</title><style>
  body{background:#f4f6f4;color:#173b38;font:15px system-ui;margin:6vw auto;padding:0 4vw;max-width:1080px}
  small{color:#447570;letter-spacing:2px}h1{margin:10px 0 30px}section{display:flex;gap:12px;margin:22px 0}
  article,main{background:white;border:1px solid #dce6e4;border-radius:12px;padding:1.4em;flex:1;overflow:auto}
  strong{display:block;font-size:2rem;font-variant-numeric:tabular-nums}table{border-collapse:collapse;width:100%;white-space:nowrap;text-align:left}
  th,td{padding:14px 10px;border-bottom:1px solid #edf0ef}meter{accent-color:teal;width:72px}p{line-height:1.7;color:#58726c}
  @media(max-width:600px){article{padding:10px}strong{font-size:1.4rem}}
  </style><small>DSH / LOCAL RESEARCH</small><h1>检索运行概览</h1>
  <section><article>查询次数<strong>${info.requests}</strong></article><article>缓存命中<strong>${info.cacheHits}</strong></article>
  <article>有效缓存<strong>${info.cached}</strong></article></section>
  <main><table><thead><tr><th>来源</th><th>调用</th><th>有结果</th><th>空</th><th>错误</th><th>非空比例</th><th>均耗时</th><th>最近状态</th></tr></thead>
  <tbody>${rows}</tbody></table>${rows?'':'等待首次查询'}</main>
  <p>生成于 ${new Date().toLocaleString('zh-CN')}。本地快照，仅含汇总数据。非空比例不代表原文命中率。来源不配置付费密钥，实际账单未核验。</p></html>`
}
