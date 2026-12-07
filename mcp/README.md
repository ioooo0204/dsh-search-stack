# arXiv MCP — 自研零依赖实现

## 为什么自己写

npm 上有 `arxiv-mcp-server`（v0.1.5），但它需要：

```
Error: Python 3.11 or 3.12 not found. Please ensure Python >=3.11,<3.13 is installed.
```

本机 Python 是 **3.14.7**，不在支持范围。它靠 Poetry + Python 库解析 arXiv 响应。

而 arXiv 的 API 本身就是**公开的 Atom XML**，直接 HTTP 请求即可，不需要任何 SDK。

所以写了这个零依赖版本：纯 Node，只用内置的 `fetch`。

---

## 协议

标准 MCP stdio，换行分隔的 JSON-RPC 2.0。

支持的方法：

| 方法 | 作用 |
|---|---|
| `initialize` | 握手，返回协议版本和能力 |
| `notifications/initialized` | 客户端确认（无响应） |
| `tools/list` | 列出工具 |
| `tools/call` | 调用工具 |
| `ping` | 健康检查 |

---

## 提供的工具

### `arxiv_search`

按关键词 / 作者 / 分类检索论文。

**参数：**

| 名称 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `query` | string | ✅ | 关键词、标题词或作者名 |
| `maxResults` | number | | 返回条数，1~50，默认 10 |
| `sortBy` | string | | `relevance`（默认）或 `submittedDate` |
| `category` | string | | arXiv 分类过滤，如 `cs.LG` / `cs.CL` / `stat.ML` / `cs.CV` |

**返回格式：**

```
1. From Reusing to Forecasting: Accelerating Diffusion Models with TaylorSeers
   arXiv: 2503.06923  |  2025-03-10  |  cs.CV
   Authors: Jiacheng Liu, Chang Zou, Yuanhuiyi Lyu, Junjie Chen et al. (5 total)
   PDF: https://arxiv.org/pdf/2503.06923
   Abstract: Diffusion Transformers (DiT) have revolutionized high-fidelity image...

2. FSampler: Training Free Acceleration of Diffusion Sampling via Epsilon Extrapolation
   arXiv: 2511.09180  |  2025-11-12  |  cs.LG
   ...
```

每篇包含：序号、标题、arXiv id、发布日期、主分类、作者（最多 4 个 + 总数）、PDF 链接、摘要（截断到 600 字）。

### `arxiv_fetch`

按 arXiv id 取单篇论文的完整元数据。

**参数：**

| 名称 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | ✅ | arXiv id，可带或不带版本号 |

**id 容错**：自动剥离这些前缀和后缀
- `https://arxiv.org/abs/2503.06923` → `2503.06923`
- `https://arxiv.org/pdf/2503.06923` → `2503.06923`
- `2503.06923.pdf` → `2503.06923`
- `2503.06923v2` → `2503.06923`

---

## 实现要点

### arXiv API

```
GET http://export.arxiv.org/api/query
```

**参数：**
```
search_query=all:transformer AND cat:cs.LG
start=0
max_results=10
sortBy=relevance|submittedDate
sortOrder=descending
```

`search_query` 语法：
- `all:关键词` — 全字段搜索
- `cat:cs.LG` — 分类过滤
- `au:作者名` — 作者搜索
- `ti:标题词` — 标题搜索
- `AND` / `OR` / `ANDNOT` — 布尔组合

### XML 解析

用正则提取，不引第三方库：

```js
function pick(xml, tag) {
    const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
    return m ? decodeXml(m[1].trim()) : "";
}

function pickAll(xml, tag) {
    const out = [];
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g");
    let m;
    while ((m = re.exec(xml)) !== null) out.push(decodeXml(m[1].trim()));
    return out;
}
```

`decodeXml()` 处理五个标准实体 + 数字实体：
```js
.replace(/&lt;/g, "<")
.replace(/&gt;/g, ">")
.replace(/&quot;/g, '"')
.replace(/&apos;/g, "'")
.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
.replace(/&amp;/g, "&")     // ← 必须最后，否则会二次解码
```

### 条目解析

每个 `<entry>` 提取：

| 字段 | 来源 |
|---|---|
| `id` | `<id>` 标签，剥离 `https://arxiv.org/abs/` 前缀和 `v\d+` 后缀 |
| `title` | `<title>` |
| `summary` | `<summary>` |
| `published` | `<published>` |
| `updated` | `<updated>` |
| `authors` | 所有 `<name>` 标签 |
| `categories` | 所有 `<category term="...">` 属性 |
| `primaryCategory` | `<arxiv:primary_category term="...">` |
| `pdfUrl` | `<link title="pdf" href="...">`，缺失时用 `https://arxiv.org/pdf/{id}` |

### 错误处理

工具调用失败时返回 `isError: true`：

```js
return send({
    jsonrpc: "2.0",
    id,
    result: {
        content: [{ type: "text", text: `Error: ${error?.message ?? error}` }],
        isError: true
    }
});
```

不会让整个 MCP 崩溃。

### 超时

所有 HTTP 请求 30 秒超时：

```js
signal: AbortSignal.timeout(30000)
```

---

## 测试

### 手动握手

```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "D:\Nodejs\node.exe"
$psi.Arguments = '"C:\Users\YOUR_USERNAME\.dsh\mcp-servers\arxiv-mcp.mjs"'
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$p = [System.Diagnostics.Process]::Start($psi)

$p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}')
$p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
$p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"arxiv_search","arguments":{"query":"attention","maxResults":2}}}')
$p.StandardInput.Flush()
Start-Sleep -Seconds 18

$p.StandardOutput.ReadToEnd()
$p.Kill()
```

**预期输出（三个响应）：**

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"arxiv-mcp","version":"1.0.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"arxiv_search",...},{"name":"arxiv_fetch",...}]}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"1. Do You Even Need Attention?..."}]}}
```

### 在 DSH 里测

```
arxiv_search query="diffusion model sampling acceleration" maxResults=3
```

**实测结果（2026-12-07）：**

```
1. From Reusing to Forecasting: Accelerating Diffusion Models with TaylorSeers
   arXiv: 2503.06923  |  2025-03-10  |  cs.CV
   Authors: Jiacheng Liu, Chang Zou, Yuanhuiyi Lyu, Junjie Chen et al. (5 total)
   PDF: https://arxiv.org/pdf/2503.06923

2. FSampler: Training Free Acceleration of Diffusion Sampling via Epsilon Extrapolation
   arXiv: 2511.09180  |  2025-11-12  |  cs.LG
   Authors: Michael A. Vladimir

3. Accelerating Guided Diffusion Sampling with Splitting Numerical Methods
   arXiv: 2301.11558  |  2023-01-27  |  cs.CV
   Authors: Suttisak Wizadwongsa, Supasorn Suwajanakorn
```

---

## 已知限制

| 限制 | 说明 |
|---|---|
| 只有 arXiv | 不含 PubMed / Semantic Scholar / bioRxiv |
| 无全文 | 只返回元数据和摘要，不下载 PDF 正文 |
| 摘要截断 600 字 | 完整摘要通常 1000~2000 字 |
| arXiv API 限速 | 官方建议 3 秒 1 次，高频调用会被临时封 |
| 无缓存 | 每次调用都打 API |

**要扩展**：在 `TOOLS` 数组加定义，在 `handle()` 的 `tools/call` 分支加处理函数。
