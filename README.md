# DSH 搜索与抓取栈 — 完整技术档案

> 这份文档的目的：**任何人（或任何 AI）从零读完，就能接手维护和升级这套配置。**
>
> 最后更新：2026-12-07
> 目标环境：Windows 10 22H2 (10.0.19045) / DSH 0.2.2-rc.5 / Node 24.22.1 / pnpm 12.16.1
> 核心约束：**零成本**（不花钱）

---

## 目录

1. [这套东西是干什么的](#1-这套东西是干什么的)
2. [最终架构](#2-最终架构)
3. [完整文件清单](#3-完整文件清单)
4. [配置详解](#4-配置详解)
5. [两个代码补丁（为什么必须打）](#5-两个代码补丁为什么必须打)
6. [自动化机制](#6-自动化机制)
7. [已验证的能力](#7-已验证的能力)
8. [做不到的 6 项（结构性缺失）](#8-做不到的-6-项结构性缺失)
9. [踩过的坑（完整记录）](#9-踩过的坑完整记录)
10. [日常维护](#10-日常维护)
11. [升级指南](#11-升级指南)
12. [故障排查](#12-故障排查)
13. [从零重建](#13-从零重建)

---

## 1. 这套东西是干什么的

### 目标

在**不花钱**的前提下，把 DSH 的网页搜索和网页抓取做到免费生态的上限。

### 原始问题

DSH 默认搜索依赖 `DEEPSEEK_API_KEY`（DeepSeek 官方搜索 API，按次计费）。用户账户余额为负（-0.04 元），所有官方搜索调用返回 HTTP 402 `Insufficient Balance`。

### 解决思路

1. **换掉付费引擎** → 用 35 个免 key 的免费引擎
2. **扩大索引面** → 多引擎并发 + 按相关度融合
3. **补上反爬能力** → playwright + Firecrawl 双链
4. **补齐垂直领域** → 学术 / 代码 / 官方文档 / 新闻 / 百科 / 视频

---

## 2. 最终架构

### 分层图

```
┌─────────────────────────────────────────────────────────────┐
│  模型层（Agent）                                              │
│  web_search / multi_search / advanced_search                │
│  advance_fetch / web_fetch / platform_search / video_search  │
│  arxiv_search / arxiv_fetch（MCP）                           │
└─────────────────────────────────────────────────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        ▼                   ▼                   ▼
┌───────────────┐   ┌───────────────┐   ┌───────────────┐
│  搜索层        │   │  抓取层        │   │  垂直层        │
│               │   │               │   │               │
│ dsh-union-    │   │ dsh-web-fetch │   │ context7 MCP  │
│ search        │   │ -playwright   │   │ github MCP    │
│ 0.41.2        │   │ 0.2.23        │   │ arxiv MCP     │
│               │   │               │   │               │
│ 69 引擎        │   │ Readability   │   │ 官方文档       │
│ 35 免 key      │   │ Cloudflare    │   │ 代码搜索       │
│               │   │ PDF 原生      │   │ 学术论文       │
│               │   │ Firecrawl 兜底│   │               │
└───────────────┘   └───────────────┘   └───────────────┘
        │                   │
        ▼                   ▼
┌───────────────┐   ┌───────────────┐
│ dsh-browser-  │   │ Firecrawl     │
│ cdp 1.27.4    │   │ 匿名档         │
│               │   │ api.firecrawl │
│ 登录墙重抓     │   │ .dev/v2/scrape│
│ 9 个浏览器档   │   │ 无需 key       │
└───────────────┘   └───────────────┘
```

### 数据流：一次 `multi_search` 调用

```
用户 query
    │
    ▼
routeEngines(query)          ← 按语言选路由头
    │  中文: [firecrawl, anysearch, keenable, bing, so360, baidu, aliyun]
    │  英文: [firecrawl, anysearch, keenable, exa, tavily, bing]
    ▼
取前 3~4 个引擎并发请求
    │
    ├── firecrawl  → POST api.firecrawl.dev/v2/search
    ├── anysearch  → MCP 匿名
    ├── keenable   → MCP 匿名
    └── bing       → HTML SERP 解析
    │
    ▼
按 URL 归一化去重
    │
    ▼
rankMergedResults()          ← 融合排序
    │  质量分 = 0.6 + 0.4 × normalize(score)
    │  同域第 k 条 × 0.55^k（域名衰减）
    │  跨引擎命中加权（seenIn 计数）
    ▼
输出（带 <untrusted-web-content> 边界）
```

### 数据流：一次 `web_fetch` 调用

```
URL
 │
 ▼
validateFetchUrl()           ← 返回 URL 对象（注意：不是字符串！）
 │
 ▼
PlaywrightFetchProvider.fetch()
 │
 ├─ semaphore.acquire()      ← 并发控制
 ├─ openSession()            ← CDP 或本地浏览器
 │
 ▼
retrieve()
 ├─ navigate()
 ├─ Cloudflare 挑战检测与等待
 ├─ classifyContentType()
 │   ├─ pdf  → downloadPdfBytes → extractPdfMarkdown
 │   ├─ text → 直接返回
 │   └─ html → deepCaptureWalk → Readability → Turndown
 │
 ▼
返回 { url, statusCode, body, truncated }
 │
 ▼
★ statusCode >= 400 ?
 │
 ├─ 否 → 直接返回结果
 │
 └─ 是 → firecrawlFallbackFetch()   ← 补丁 2 插入点
          POST api.firecrawl.dev/v2/scrape
          返回 data.data.markdown
          │
          ├─ 长度 >= 200 → 返回 { statusCode: 200, body: {kind:"text"} }
          └─ 否则        → 返回原 4xx 结果
```

---

## 3. 完整文件清单

### 3.1 用户配置（会被插件改写）

| 路径 | 作用 | 谁写它 |
|---|---|---|
| `~/.dsh/profiles/desktop/cordis.patch.yml` | **主配置**，2310 行，27 个顶层条目 | 你 + 6 个插件 |
| `~/.dsh/profiles/desktop/package.json` | 依赖清单 + scripts + bundle 列表 | pnpm / 你 |
| `~/.dsh/profiles/desktop/pnpm-lock.yaml` | 依赖锁 | pnpm |
| `~/.dsh/profiles/desktop/cordis.yml` | profile 根，内容为 `[]` | 只读，不要改 |

**会写 `cordis.patch.yml` 的插件**（重要！）：
```
@restregular/dsh-pocket
dsh-connect-workbuddy
dsh-purge
dsh-union-search      ← 会 pin web.searchProvider / fetchProvider
dsh-windows-mcp
dshmarket
```

### 3.2 自定义代码（本次任务创建）

| 路径 | 大小 | 作用 |
|---|---|---|
| `~/.dsh/patches/apply-search-patches.mjs` | 13 KB | 补丁器，幂等，自动重打两个补丁 |
| `~/.dsh/mcp-servers/arxiv-mcp.mjs` | 8 KB | 手写 arXiv MCP，零依赖 |

### 3.3 node_modules 里被修改的文件

| 路径 | 改了什么 |
|---|---|
| `node_modules/dsh-union-search/lib/index.js` | `routeEngines()` 的 `routeHead` 数组 |
| `node_modules/dsh-web-fetch-playwright/lib/index.js` | 新增 `firecrawlFallbackFetch()` + `fetch()` 中两处调用 |

**这两个文件的改动会在插件升级时被覆盖**，靠 `postinstall` 自动恢复。

### 3.4 MCP 服务

| serverName | transport | 目标 | 依赖 |
|---|---|---|---|
| `playwright` | stdio | `npx -y @playwright/mcp@latest` | npx |
| `context7` | http | `https://mcp.context7.com/mcp` | 无 |
| `github` | stdio | `node_modules/@modelcontextprotocol/server-github/dist/index.js` | 本地包 + token |
| `arxiv` | stdio | `~/.dsh/mcp-servers/arxiv-mcp.mjs` | 无（纯 Node） |

### 3.5 凭据

| 位置 | 内容 |
|---|---|
| `~/.dsh/.credentials.yaml` | `DEEPSEEK_API_KEY`（余额 -0.04）、`GITHUB_PERSONAL_ACCESS_TOKEN` |
| `cordis.patch.yml` 第 2290 行 | GitHub token（**明文**，因为 MCP env 不支持引用凭据中心） |

---

## 4. 配置详解

### 4.1 `web` 条目（DSH 核心）

```yaml
- id: web
  name: "@deepseek-ai/dsh-web"
  config:
    searchProvider: ddg        # 会被 union-search 运行时改写
    fetchProvider: playwright  # 保持 playwright，不要改成 union-search
```

**为什么 `fetchProvider` 保持 `playwright`：**

`dsh-union-search` 的 `FETCH_PIN_NEUTRAL` 数组只包含：
```js
[undefined, null, "deepseek-fetch-api", "http", "union-search"]
```

`playwright` 不在其中，所以 `fetchTakeover: true` **不会**接管。这是故意的：

- `playwright` 提供 Readability 正文提取、Cloudflare 挑战处理、PDF 原生解析
- `union-search` 提供 `advance_fetch` 工具（独立工具，不冲突）
- 两者并存，各司其职

**如果你想让 union-search 接管 web_fetch**：把 `fetchProvider` 改成 `http` 或删掉这一行，它就会被 pin 成 `union-search`。但会失去 playwright 的能力。

### 4.2 `web-search-free` 条目（主搜索插件）

```yaml
- id: web-search-free
  name: dsh-union-search
  config:
    tinyfishApiKey: YOUR_TINYFISH_KEY
    provider: multi
    disabledEngines:
      - so_51cto
    bingMarket: zh-CN
    advanceFetchEnabled: true
    fetchTakeover: true
    browserFetchTier: true
    searxngLanguage: auto
    safeSearch: off
    fallbackOn:
      - quota
      - auth
      - bot-wall
      - transient
      - invalid-response
      - unknown
```

**关键字段说明：**

| 字段 | 值 | 含义 |
|---|---|---|
| `provider` | `multi` | 并发多引擎 + 融合去重。其他选项：`auto`（智能路由）、单个引擎 id |
| `advanceFetchEnabled` | `true` | 启用 `advance_fetch` 工具（整页转 GFM + CSS 选择器 + 字段抽取） |
| `fetchTakeover` | `true` | 尝试接管 `web.fetchProvider`（因 playwright 不在白名单，实际不接管） |
| `browserFetchTier` | `true` | 登录墙页面用 dsh-browser-cdp 的已登录浏览器重抓 |
| `fallbackOn` | 全部 6 类 | 任何失败都触发回退到下一个引擎 |
| `disabledEngines` | `[so_51cto]` | 该引擎有 `_0x` 混淆 + `EO_Bot_Ssid` 反爬，插件自己也标注 blocked |

**`fallbackOn` 六类失败：**

| 类别 | 触发条件 | 处理 |
|---|---|---|
| `quota` | HTTP 402 / `NO_MORE_CREDITS` | 立即回退 + 进程级冷却 |
| `auth` | 401 / 403 / key 无效 | 立即回退 + 会话级冷却 |
| `bot-wall` | DDG 反爬挑战 | 回退 + 60 秒短冷却 |
| `transient` | 超时 / 5xx / 429 | 同引擎重试一次再回退 |
| `invalid-response` | 解析失败 / 0 结果 | 回退但不冷却 |
| `unknown` | 其他 | 回退 |

### 4.3 MCP 四个服务

```yaml
# 1. playwright（原有，改用绝对路径 npx）
- id: playwright-mcp-bridge
  name: "@deepseek-ai/dsh-mcp-client"
  config:
    serverName: playwright
    transport: stdio
    command: D:\Nodejs\npx.cmd          # ← 必须是绝对路径
    args: [-y, "@playwright/mcp@latest",
           "--user-data-dir=C:\\Users\\WIT_User\\.dsh\\browser-profile",
           --headless]

# 2. context7（http 传输，无需依赖）
- id: context7-mcp-bridge
  config:
    serverName: context7
    transport: http
    url: https://mcp.context7.com/mcp

# 3. github（本地包路径，不能用 npx）
- id: github-mcp-bridge
  config:
    serverName: github
    transport: stdio
    command: D:\Nodejs\node.exe
    args: ['C:\Users\WIT_User\.dsh\profiles\desktop\node_modules\@modelcontextprotocol\server-github\dist\index.js']
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: ghp_...

# 4. arxiv（自研）
- id: arxiv-mcp-bridge
  config:
    serverName: arxiv
    transport: stdio
    command: D:\Nodejs\node.exe
    args: ['C:\Users\WIT_User\.dsh\mcp-servers\arxiv-mcp.mjs']
```

**三个关键点：**

1. **`command` 必须绝对路径**。`npx` 在 DSH 工作目录下会报 `Cannot find module 'C:\...\node_modules\npm\bin\npx-cli.js'`。
2. **YAML 里 Windows 路径用单引号**。双引号会被当转义序列，`\U` 触发 `expected hexadecimal character` 错误。
3. **`- insert:` 是顶层条目**，其下序列项缩进 4 空格，与文件里已有的 `- insert:` 块保持一致。

---

## 5. 两个代码补丁（为什么必须打）

### 补丁 1：`union-search-route-head`

**文件**：`node_modules/dsh-union-search/lib/index.js`
**位置**：第 7276 行 `routeEngines()` 函数内

**原始代码：**
```js
const routeHead = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(query ?? "")) ? [
    "bing",
    "baidu",
    "so360",
    "aliyun",
    "anysearch"
] : [
    "bing",
    "exa",
    "tavily"
];
```

**打补丁后：**
```js
const routeHead = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(query ?? "")) ? [
    "firecrawl",
    "anysearch",
    "keenable",
    "bing",
    "so360",
    "baidu",
    "aliyun"
] : [
    "firecrawl",
    "anysearch",
    "keenable",
    "exa",
    "tavily",
    "bing"
];
```

**为什么必须改：**

`multi` 模式只取路由头的前 3~4 个引擎。原始顺序里 `firecrawl` / `keenable` 排不进去，实际只会用到 `bing` + `so360`。

实测对比：
```
改前: enginesUsed: [bing, so360]                    ← 2 个引擎
改后: enginesUsed: [firecrawl, anysearch, keenable] ← 3 个引擎，含交叉验证
```

`baidu` 需要 key（每日 50 次免费），`exa` 匿名经常 429，`tavily` 匿名有日配额。把 `firecrawl` / `anysearch` / `keenable` 提前，这三个是当前最稳定的免 key 源。

### 补丁 2：`playwright-firecrawl-fallback`

**文件**：`node_modules/dsh-web-fetch-playwright/lib/index.js`
**三段改动：**

**第 1 段：新增函数**（插在 `var PlaywrightFetchProvider = class {` 之前）

```js
async function firecrawlFallbackFetch(url, signal) {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 45e3);
        const onAbort = () => controller.abort();
        signal?.addEventListener("abort", onAbort, { once: true });
        let response;
        try {
            response = await fetch("https://api.firecrawl.dev/v2/scrape", {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ url, formats: ["markdown"] }),
                signal: controller.signal
            });
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        }
        if (!response.ok) return null;
        const data = await response.json();
        const md = data?.data?.markdown;
        return typeof md === "string" ? md : null;
    } catch {
        return null;
    }
}
```

**第 2 段：状态码拦截**（`fetch()` 方法内，`retrieve()` 返回后）

```js
try {
    const result = await this.retrieve(session, url, config, deadline);
    /*
     * 站点用 HTTP 4xx 直接拒绝自动化浏览器时，playwright 会把该状态码
     * 当作正常结果返回（不抛异常），内容往往是反爬提示而不是正文。
     * 这里按「状态码 >= 400」判定失败，交给 Firecrawl 匿名档重取。
     */
    if (result?.statusCode >= 400 && !(deadline.signal ?? signal)?.aborted) {
        const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
        if (md && md.trim().length >= 200) return capResult(url.toString(), 200, {
            kind: "text",
            content: md
        });
    }
    return result;
} finally {
    deadline.signal.removeEventListener("abort", onAbort);
}
```

**第 3 段：catch 兜底**（异常路径也走 Firecrawl）

```js
} catch (error) {
    try {
        if ((deadline.signal ?? signal)?.aborted) throw error;
        const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
        if (md && md.trim().length >= 200) return capResult(url.toString(), 200, {
            kind: "text",
            content: md
        });
    } catch {}
    throw translateError(error, deadline);
}
```

**为什么必须改（两个致命坑）：**

**坑 A：403 不抛异常。** playwright 第 61637 行：
```js
const statusCode = finalResponse.status();  // 403 被当作正常结果返回
```
所以写在 `catch` 块里的兜底永远不触发。必须在返回前按 `statusCode >= 400` 拦截。

**坑 B：`url` 是 URL 对象不是字符串。** `validateFetchUrl()` 返回 `new URL(input)`。直接把 `url` 放进返回结果，宿主序列化时报：
```
Error: tool "web_fetch" returned invalid output: value is not lossless JSON
```
必须用 `url.toString()`。这也是源码里其他地方的既有写法（第 61683、61699 行等）。

**实测效果：**
```
改前: web_fetch 知乎 → HTTP 403，返回 {"error":{"code":40362}}
改后: web_fetch 知乎 → HTTP 200，14560 字完整正文
```

---

## 6. 自动化机制

### 6.1 补丁器

**文件**：`~/.dsh/patches/apply-search-patches.mjs`

**工作原理：**
1. 按**内容特征**（marker）判断补丁是否在位，不依赖版本号
2. 缺失则按 `find` / `replace` 字面量替换补上
3. 打补丁前自动备份（`.bak-autopatch-<时间戳>`）
4. 顺手给 `cordis.patch.yml` 拍快照（保留 10 份，内容未变则去重）
5. 锚点找不到时返回退出码 1 并明确报错，**不静默失败**

### 6.2 挂载点

`package.json` 的 scripts：

```json
{
  "scripts": {
    "postinstall": "node ../../patches/apply-search-patches.mjs",
    "postupdate": "node ../../patches/apply-search-patches.mjs",
    "patch:search": "node ../../patches/apply-search-patches.mjs",
    "patch:search:check": "node ../../patches/apply-search-patches.mjs --check",
    "patch:search:revert": "node ../../patches/apply-search-patches.mjs --revert"
  }
}
```

`postinstall` 在 `pnpm install` / `pnpm update` 后自动执行。`postupdate` 不是 pnpm 的生命周期，永远不会触发——它只是占位，真正干活的是 `postinstall`。

**已验证**：把两个文件还原成插件原始状态 → 跑 `pnpm install` → 补丁自动恢复，日志：
```
. postinstall:   [PATCH] union-search-route-head
. postinstall:            已打上（备份 index.js.bak-autopatch-...）
. postinstall:   [PATCH] playwright-firecrawl-fallback
. postinstall:            已补 3 段（备份 index.js.bak-autopatch-...）
```

### 6.3 已知漏网情况

如果你在 **DSH 插件页点升级**且中途中断，`postinstall` 可能没跑完。

**手动确认**：
```powershell
cd ~/.dsh/profiles/desktop
pnpm patch:search:check
```
看到两个 `[OK]` 就是好的。

---

## 7. 已验证的能力

全部为 2026-12-07 实测结果。

### 7.1 搜索

| 测试 | 结果 |
|---|---|
| `multi_search` 中文 | `enginesUsed: [firecrawl, anysearch, keenable]`，跨引擎交叉命中 |
| `multi_search` 英文 | 同上 |
| 引擎并发 | 3 引擎并发，按 URL 去重，`seenIn` 标注来源 |
| 域名多样性 | 前 10 条结果来自 10 个不同域名 |

**当前可用引擎（实测）：**
```
firecrawl   ✅ 免 key，稳定
anysearch   ✅ 免 key，稳定
keenable    ✅ 免 key，稳定
bing        ✅ 免 key，稳定
so360       ✅ 免 key
tinyfish    ✅ 有 key（YOUR_TINYFISH_KEY）
tavily      ⚠️ 匿名有日配额，间歇 429
exa         ⚠️ 匿名经常 429
baidu       ❌ 需要 key
```

### 7.2 抓取

| 场景 | playwright | Firecrawl 兜底 | 结果 |
|---|---|---|---|
| 普通网页 | ✅ | — | Readability 提取正文 |
| 知乎专栏 | ❌ 403 | ✅ | **14560 字**完整正文 |
| GitHub 仓库页 | ✅ | — | 整页 Markdown |
| PDF | ✅ 原生解析 | — | 最多 500 页 |
| Cloudflare 挑战 | ✅ 等待清除 | — | 可配置重试次数 |
| SPA | ✅ 渲染后抓 | — | 滚动预算内深度捕获 |

### 7.3 垂直领域

| 工具 | 实测结果 |
|---|---|
| `advance_fetch` | ✅ 整页转 GFM，支持 CSS 选择器 + 字段抽取 |
| `arxiv_search` | ✅ 返回 3 篇论文，含标题/作者/摘要/PDF 链接/分类 |
| `platform_search` | ✅ GitHub / V2EX / B站 / Reddit / HN / SO / Wikipedia / npm / YouTube / Vimeo |
| `video_search` | ✅ Bing Videos + DDG Videos 双源 |

**arxiv_search 实测输出样例：**
```
1. From Reusing to Forecasting: Accelerating Diffusion Models with TaylorSeers
   arXiv: 2503.06923  |  2025-03-10  |  cs.CV
   Authors: Jiacheng Liu, Chang Zou, Yuanhuiyi Lyu, Junjie Chen et al. (5 total)
   PDF: https://arxiv.org/pdf/2503.06923
   Abstract: Diffusion Transformers (DiT) have revolutionized...
```

---

## 8. 做不到的 6 项（结构性缺失）

**这些不是配置问题，是商业问题。免费拿不到。**

| # | 维度 | 为什么做不到 | 补上需要什么 |
|---|---|---|---|
| 1 | **Google 稳定索引** | 只能走浏览器档（`google_browser`），需要人工过 reCAPTCHA，cookie 复用 2~3 次失效 | Google CSE（$5/1000 次，100 次/日免费） |
| 2 | **百度稳定索引** | 需要 key（每日 50 次免费）或浏览器档过验证码 | 百度千帆 API key（免费 50 次/日） |
| 3 | **权威性评分** | `authority` 字段（0~4）全世界只有 DeepSeek 官方搜索 API 提供 | DeepSeek 充值（5 元/1000 次） |
| 4 | **长摘要** | 官方 `summary` 600~800 字，免费引擎只有 snippet 100~300 字 | 同上 |
| 5 | **实时新闻** | 没有 Google News 级别的实时索引 | Google News API 或付费新闻源 |
| 6 | **稳定性保证** | 匿名配额随时耗尽，429 是常态 | 正式 API key |

**注意：** 第 3、4 项可以通过 DeepSeek 充值 5 元一次性解决（1 元 = 200 次搜索）。这是唯一能补上「权威性」这一维的方式。

---

## 9. 踩过的坑（完整记录）

按时间顺序，每个坑都记录了现象、根因、修法。

### 坑 1：`deepseek-official` 一小时内耗尽 1 元余额

**现象**：账户余额从 1 元变成 -0.04 元。

**根因**：
- `deepseek-official` 在 `zhPool` / `enPool` 里
- `multiMaxEngines: 0`（不限）导致每次 multi 都调用它
- 它是完整模型轮次（`model: deepseek-flash`, `max_tokens: 4096`），按 token 计费
- 12-07 11 时一小时内 136 次成功调用

**修法**：移出池，`multiMaxEngines` 改为 4。（换插件后这条已不适用）

### 坑 2：402 后仍反复调用 128 次

**现象**：余额已为负，仍持续请求。

**根因**：`runEngineTest` 路径不设冷却，`applyFailureCooldown` 只在 `provider.search` 的 catch 中调用。

**修法**：换插件后新版有完整失败分类和冷却机制。

### 坑 3：Bing 英文查询返回 0 条

**现象**：`transformers attention mechanism` 返回空。

**根因**：`looksRelevant()` 要求 `matched.size >= 2`（命中 2 个不同词），该查询只命中 1 词被判垃圾。

**修法**：放宽为 `return enoughSources && titleHits > 0`。

### 坑 4：GitHub 页面 497KB 被宿主截断

**现象**：大页面只返回标题。

**根因**：宿主 `truncate-before-convert` 流程先截断再转换。

**修法**：`dsh-union-search` 的 `advance_fetch` 在插件侧完成转换（`kind:text`），绕开宿主截断。这也是换插件的原因之一。

### 坑 5：npx 在 DSH 工作目录下失效

**现象**：新加的 MCP 全部启动失败。

**根因**：
```
Error: Cannot find module 'C:\Users\WIT_User\Desktop\dsh\1\node_modules\npm\bin\npx-cli.js'
```
npx 在 DSH 的工作目录下解析 npm 模块路径失败。

**修法**：`command` 改用绝对路径 `D:\Nodejs\npx.cmd`，或直接用 `D:\Nodejs\node.exe` + 本地包路径。

### 坑 6：arxiv-mcp-server 需要 Python 3.11/3.12

**现象**：
```
Error: Python 3.11 or 3.12 not found. Please ensure Python >=3.11,<3.13 is installed.
```

**根因**：本机 Python 是 3.14.7，不在支持范围。

**修法**：自己写零依赖版本 `~/.dsh/mcp-servers/arxiv-mcp.mjs`，直接打 arXiv Atom API。

### 坑 7：YAML 里 Windows 路径用双引号报错

**现象**：
```
YAMLException: expected hexadecimal character (2288:18)
```

**根因**：`"C:\Users\..."` 里 `\U` 被当作 Unicode 转义。

**修法**：改单引号 `'C:\Users\...'`。

### 坑 8：`- insert:` 块内注释行破坏序列

**现象**：YAML 解析报 `bad indentation of a sequence entry`。

**根因**：在 `- insert:` 下的序列项之间插入了缩进 4 空格的注释行。

**修法**：注释要么去掉，要么缩进与序列项对齐。最终方案是把新 MCP 写成独立的顶层 `- insert:` 条目，追加到文件末尾。

### 坑 9：Firecrawl 兜底写在 catch 里不触发

**现象**：`web_fetch` 知乎仍然 403。

**根因**：playwright 收到 403 不抛异常，第 61637 行 `const statusCode = finalResponse.status()` 把它当正常结果返回。

**修法**：在 `retrieve()` 返回后按 `statusCode >= 400` 拦截。

### 坑 10：`value is not lossless JSON`

**现象**：
```
Error: tool "web_fetch" returned invalid output: value is not lossless JSON
```

**根因**：`validateFetchUrl()` 返回 `URL` 对象，直接放进返回结果的 `url` 字段。`JSON.stringify` 能过，但宿主严格序列化器判定非无损。

**修法**：用 `url.toString()`。

### 坑 11：计划任务需要管理员权限

**现象**：`Register-ScheduledTask` 报「拒绝访问」。

**修法**：放弃计划任务，改用 `postinstall` 钩子（用户级，无需提权）。

---

## 10. 日常维护

### 10.1 你只需要记住一条命令

```powershell
cd ~/.dsh/profiles/desktop
pnpm patch:search:check
```

输出：
```
═══ DSH 搜索/抓取栈补丁 ═══
  [CONF] cordis.patch.yml
           （--check 模式，不快照）
  [OK  ] union-search-route-head
           已在位
  [OK  ] playwright-firecrawl-fallback
           已在位
```

两个 `[OK]` 就是健康。

### 10.2 补丁器全部命令

| 命令 | 作用 |
|---|---|
| `pnpm patch:search` | 手动打补丁 |
| `pnpm patch:search:check` | 只检查，不改文件 |
| `pnpm patch:search:revert` | 从最新 `.bak-autopatch-*` 还原 |

### 10.3 配置文件快照

位置：`~/.dsh/patches/config-snapshots/`
规则：内容变动时存一份，保留最近 10 份，内容未变则去重。

### 10.4 什么时候需要找我

| 情况 | 需要人工 |
|---|---|
| 插件日常升级 | ❌ 自动 |
| 补丁器报 `[FAIL] 锚点未找到` | ✅ 插件内部结构变了 |
| 想加新引擎 / 新 MCP | ✅ |
| 想换成付费方案 | ✅ |
| `cordis.patch.yml` 被插件改坏 | ✅ 从快照恢复 |

---

## 11. 升级指南

### 11.1 升级插件（安全）

```powershell
cd ~/.dsh/profiles/desktop
pnpm update dsh-union-search
pnpm update dsh-web-fetch-playwright
```

`pnpm update` 结束时会跑根包的 `postinstall`，补丁自动重打（pnpm 没有 `postupdate` 这个生命周期，那一行是无效的，留着无害）。

**升级后必做**：跑一次 `pnpm patch:search:check`。

### 11.2 如果补丁器报 FAIL

说明插件改了内部结构，锚点失效。需要：

1. 打开报错的文件，找到对应函数
2. 读出新的代码结构
3. 更新 `apply-search-patches.mjs` 里的 `find` / `replace`
4. 重新跑 `pnpm patch:search`

**具体怎么改**：看第 5 章，找到补丁对应的原始代码，按新结构改写 `find`，`replace` 保持目标逻辑不变。

### 11.3 升级 DSH 本体

DSH 本体升级**不会**覆盖 `cordis.patch.yml`。但要注意：

- 插件 API 可能变化，`dsh-union-search` / `dsh-web-fetch-playwright` 可能需要升版本
- `engines.dsh` 字段声明了兼容范围：`dsh-union-search` 是 `>=0.1.0-rc.2 <0.3.0-0`
- 当前 DSH 是 `0.2.2-rc.5`，在范围内

---

## 12. 故障排查

### 12.1 搜索完全不能用

**检查顺序：**

1. 插件是否加载
   ```powershell
   Get-ChildItem ~/.dsh/profiles/desktop/node_modules/dsh-union-search/package.json
   ```

2. 配置是否被改坏
   ```powershell
   # 看 web-search-free 条目的 name 是不是 dsh-union-search
   Select-String -Path ~/.dsh/profiles/desktop/cordis.patch.yml -Pattern "web-search-free" -Context 0,2
   ```

3. 从快照恢复
   ```powershell
   Get-ChildItem ~/.dsh/patches/config-snapshots | Sort-Object Name -Descending | Select-Object -First 1
   # 手动复制最新快照覆盖 cordis.patch.yml
   ```

### 12.2 某个引擎一直失败

正常。免费引擎有配额。检查：

```powershell
# 看配置里的 disabledEngines
Select-String -Path ~/.dsh/profiles/desktop/cordis.patch.yml -Pattern "disabledEngines" -Context 0,3
```

要临时禁用一个引擎，加到 `disabledEngines` 数组即可。

### 12.3 web_fetch 抓不到某站

**判断路径：**

1. 先试 `advance_fetch`（union-search 的独立工具，走不同链路）
2. 如果 `advance_fetch` 能抓但 `web_fetch` 不能 → playwright 那条链有问题
3. 如果两个都不能 → 站点反爬很强，或需要登录

**手动验证 Firecrawl 是否可用：**
```powershell
node -e "fetch('https://api.firecrawl.dev/v2/scrape',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:'https://example.com',formats:['markdown']})}).then(r=>r.json()).then(j=>console.log(j?.data?.markdown?.length))"
```

### 12.4 MCP 不工作

**检查进程：**
```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "mcp|arxiv|context7|github" } | Select-Object ProcessId,CommandLine
```

**手动测试 arxiv MCP：**
```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "D:\Nodejs\node.exe"
$psi.Arguments = '"C:\Users\WIT_User\.dsh\mcp-servers\arxiv-mcp.mjs"'
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}')
$p.StandardInput.Flush()
Start-Sleep -Seconds 3
$p.StandardOutput.ReadToEnd()
$p.Kill()
```

**手动测试 context7：**
```powershell
$body = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}'
Invoke-WebRequest -Uri "https://mcp.context7.com/mcp" -Method Post -Headers @{"Content-Type"="application/json";"Accept"="application/json, text/event-stream"} -Body $body -UseBasicParsing
```

---

## 13. 从零重建

如果要从头把这套东西装回来。

### 13.1 前置

```
Windows 10 22H2
Node.js 24.x（本机 D:\Nodejs\node.exe）
pnpm 12.x
DSH 0.2.x（本机 0.2.2-rc.5）
```

### 13.2 安装插件

```powershell
cd ~/.dsh/profiles/desktop

# 搜索主插件
pnpm add dsh-union-search --save-exact

# 浏览器档（登录墙重抓 + 9 个浏览器引擎）
pnpm add dsh-browser-cdp --save-exact

# 抓取（通常已装）
pnpm add dsh-web-fetch-playwright --save-exact

# GitHub MCP 本地包
pnpm add -D @modelcontextprotocol/server-github
```

### 13.3 加入 bundle 列表

编辑 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles`，加入：

```json
"dsh-web-fetch-playwright",
"dsh-union-search",
"dsh-browser-cdp"
```

**顺序有意义**：`dsh-web-fetch-playwright` 在 `dsh-union-search` 之前，这样 playwright 先注册 fetch provider。

### 13.4 配置

把本文档 `config/cordis-snippet.yml` 里的两段贴进 `cordis.patch.yml`：

1. `web` 条目（`fetchProvider: playwright`）
2. `web-search-free` 条目（`name: dsh-union-search`）

### 13.5 MCP

把 `config/mcp-snippet.yml` 里的三段贴到 `cordis.patch.yml` 末尾。

**注意路径要改成你自己的**：
- `D:\Nodejs\node.exe` → 你的 node 路径
- `C:\Users\WIT_User\` → 你的用户目录
- `ghp_...` → 你的 GitHub token

### 13.6 自定义代码

```powershell
# 补丁器
New-Item -ItemType Directory -Force -Path ~/.dsh/patches
Copy-Item patches/apply-search-patches.mjs ~/.dsh/patches/

# arXiv MCP
New-Item -ItemType Directory -Force -Path ~/.dsh/mcp-servers
Copy-Item mcp/arxiv-mcp.mjs ~/.dsh/mcp-servers/
```

### 13.7 挂载 postinstall

编辑 `~/.dsh/profiles/desktop/package.json`，加 `scripts`：

```json
"scripts": {
  "postinstall": "node ../../patches/apply-search-patches.mjs",
  "postupdate": "node ../../patches/apply-search-patches.mjs",
  "patch:search": "node ../../patches/apply-search-patches.mjs",
  "patch:search:check": "node ../../patches/apply-search-patches.mjs --check",
  "patch:search:revert": "node ../../patches/apply-search-patches.mjs --revert"
}
```

### 13.8 打补丁

```powershell
cd ~/.dsh/profiles/desktop
pnpm patch:search
```

### 13.9 重启验证

```powershell
pnpm patch:search:check      # 两个 OK
```

重启 DSH，然后测：

```
multi_search query="测试" maxResults=6
web_fetch url="https://zhuanlan.zhihu.com/p/2072845263497082828"
arxiv_search query="diffusion model" maxResults=3
advance_fetch url="https://example.com"
```

---

## 附录 A：引擎完整清单

`dsh-union-search 0.41.2` 共 69 个引擎（`ALL_ENGINES` 60 个字面量 + `BROWSER_TIER_ENGINES` 9 个展开，去重后 69）。按计费分类：

**免费免 key（35 个，即 `ENGINE_TAGS` 里 `billing: "free"` 的引擎）**
```
bing  ddg  ddg-lite  searxng  anysearch  so360
so360-baike  so360-image  so360-news  degoog  mwmbl  agy
wechat  toutiao  yahoo  yahoojp  seznam  naver  daum
googlenews  wikipedia  bilibili  sogou-video  stackoverflow  csdn
baidu_browser  so360_browser  sogou_browser  yandex_browser
mojeek_browser  ecosia_browser  brave_browser  google_browser  google_hk_browser
so_51cto(blocked)
```
注意 `FREE_ENGINES`（路由用的 32 项数组）比这个少 3 个：`so360-baike` / `so360-image` / `so360-news` 属于垂直槽，不在免费路由池里。

**送额度 freemium（17 个）**
```
exa  tavily  keenable  firecrawl  parallel  serpbase  serply
brave_api  serper  google(CSE)  jina  you  baidu  aliyun  doubao
bocha  metaso
```

**纯付费（17 个）**
```
perplexity  outcrawl  yandex_api  yuanbao  specstream  tapline
tinyfish  deepseek-tools  deepseek-official  kimi
zhihu_global  zhihu_site  zhipu
openai  gemini  claude  grok
```

**当前启用（`provider: multi` 实际会用的）**
```
中文查询路由头: firecrawl → anysearch → keenable → bing → so360 → baidu → aliyun
英文查询路由头: firecrawl → anysearch → keenable → exa → tavily → bing
```

---

## 附录 B：27 项维度完整对照

| # | 维度 | 状态 | 说明 |
|---|---|---|---|
| 1 | 索引广度 | ✅ | 69 引擎，35 免 key |
| 2 | 相关度排序 | ✅ | score + 名次归一化融合 |
| 3 | 反爬穿透 | ✅ | Firecrawl 匿名档 |
| 4 | 内容类型 | ✅ | 静态/SPA/PDF/代码/文档 |
| 5 | 结构化抽取 | ✅ | `advance_fetch` selector + fields |
| 6 | 中文社区 | ✅ | 知乎/公众号/CSDN/B站/V2EX/搜狗/头条 |
| 7 | 学术论文 | ✅ | 自研 arxiv MCP |
| 8 | 代码搜索 | ✅ | GitHub MCP |
| 9 | 官方文档 | ✅ | Context7 MCP |
| 10 | 垂直领域 | ✅ | news/baike/wiki/image/video/dev 六槽 |
| 11 | 翻页 | ✅ | 浏览器档九家 + so360 |
| 12 | 时间过滤 | ✅ | 8 引擎精确/近似 |
| 13 | 多语言 | ✅ | 中日韩俄德法西 |
| 14 | 字符集 | ✅ | GBK/GB2312 自动解码 |
| 15 | 代理分层 | ✅ | HTTP 层 + 浏览器层分开 |
| 16 | 登录墙 | ✅ | `browserFetchTier` |
| 17 | Google 索引 | ❌ | 免费只能浏览器档 |
| 18 | 百度 | ❌ | 需要 key |
| 19 | 权威性评分 | ❌ | 只有 DeepSeek 付费 API |
| 20 | 长摘要 | ❌ | 免费只有 snippet |
| 21 | 实时新闻 | ❌ | 无 Google News 级索引 |
| 22 | 稳定性 | ❌ | 匿名配额随机 429 |
| 23 | 并发控制 | ✅ | 信号量 + 超时 |
| 24 | SSRF 防护 | ✅ | 地址门 |
| 25 | 缓存 | ✅ | 5 分钟 LRU |
| 26 | 结果去重 | ✅ | URL 归一 + 同域衰减 |
| 27 | 提示注入防护 | ✅ | `<untrusted-web-content>` 边界 |

**21 / 27 落地，6 项结构性缺失。**

---

## 附录 C：关键源码位置索引

**`dsh-union-search/lib/index.js`（补丁后 465024 字节；原始包 464951）**

| 行号 | 内容 |
|---|---|
| 7191 | `DEFAULT_FALLBACK_ORDER` |
| 7267 | `enabledEngines()` |
| 7271 | `routeEngines()` ← 补丁 1 位置 |
| 7309 | `Config` schema |
| 11019 | `registerFetchProvider()` |
| 11074 | fetch takeover pin 逻辑（`const previousFetch = getWebConfigId`） |
| 11782 | `platform_search` |
| 11896 | `video_search` |
| 11998 | `advanced_search` |
| 12114 | `multi_search` |
| 12195 | `advance_fetch` |
| 12290 | `search_fetch_tool_manual` |

**`dsh-web-fetch-playwright/lib/index.js`（补丁后 792282 字节；原始包 790073）**

| 行号 | 内容 |
|---|---|
| 61158 | `MAX_BODY_CHARS = 1e5` |
| 61346 | `validateFetchUrl()` ← 返回 URL 对象 |
| 61367 | `translateError()` |
| 61391 | `firecrawlFallbackFetch()` ← 补丁 2 第 1 段 |
| 61423 | `var PlaywrightFetchProvider = class` |
| 61461 | `async fetch()` ← 补丁 2 第 2、3 段 |
| 61592 | `async retrieve()` |
| 61637 | `const statusCode = finalResponse.status()` ← 403 不抛异常的原因 |
| 61890 | `flagPartial()` |
| 62295 | `capResult()` ← 兜底返回也走这里 |

**DSH 宿主**

| 路径 | 内容 |
|---|---|
| `D:\deepseek\resources\app\lib\main.js` | Electron 主进程 |
| `D:\deepseek\resources\app\dsh\node_modules\@deepseek-ai\dsh-tool-web\lib\index.js` | `web_fetch` / `web_search` 工具定义（schema 在 780~830 行） |
| `D:\deepseek\resources\app\dsh\node_modules\@deepseek-ai\dsh-web\` | web seam |

---

## 附录 D：凭据清单

全部凭据只存在 `~/.dsh/.credentials.yaml` 的 `refs:` 段里，配置文件不再出现明文。

| 名称 | 位置 | 状态 | 用途 |
|---|---|---|---|
| `DEEPSEEK_API_KEY` | `.credentials.yaml` → `refs` | ❌ 余额 -0.04 | 未使用 |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | `.credentials.yaml` → `refs` | ✅ 有效（用户 `YOUR_GITHUB_USERNAME`，scope `public_repo`） | GitHub MCP |
| `TINYFISH_API_KEY` | `.credentials.yaml` → `refs` | ✅ 有效 | TinyFish 引擎 |

引用方式：

- **union-search**：`resolveApiKey()` 先查凭据中心（`credentials.resolve("TINYFISH_API_KEY")`），查不到才读插件配置，所以 `web-search-free` 的 `config` 里不需要写 `tinyfishApiKey`。
- **MCP（github）**：`dsh-mcp-client` 支持 `${credential:REF}` 模板，但要两个条件同时满足，缺一个就整条 MCP 不加载：
  1. config 里 `expandTemplates: true`——否则模板原样传给子进程；
  2. 条目上 `inject: [credentials]`——插件的默认 `inject` 只有 `["tools"]`，不加这条 `ctx.get("credentials")` 返回 undefined，构造期直接抛 `MCP credential templates require a credentials provider`。

  两条都已在 `github-mcp-bridge` 上配好。

**注意**：`${credential:REF}` 只对 `command` / `args` / `env` / `cwd`（stdio）和 `url` / `headers`（streamable-http）生效，别处写模板不会被替换。另外 HTTP 传输的合法值是 `streamable-http`，写成 `http` 会让整条 config 校验失败（坑 17）。

### 环境变量：`~/.dsh/.env`

除凭据中心外，还有一层 `~/.dsh/.env`。它由 `dsh-app-boot` 的 `loadLayeredEnv`（`lib/index.js:4506-4531`）加载，值会被物化进 `process.env`，优先级：

```
继承环境 > ~/.dsh/.env > 当前工作目录/.env
```

`DSH_` / `XDG_` / `DYLD_` / `BASH_FUNC_` 前缀的名字会被拒绝（`isBootstrapOnly`，`lib/index.js:4456`），普通 API key 不受影响。

当前里面只有一个：

```bash
FIRECRAWL_API_KEY=fc-...
```

它同时被两处读取：

1. **union-search 的 firecrawl 搜索引擎** —— `resolveApiKey("FIRECRAWL_API_KEY", "firecrawlApiKey")` 的最后回退是 `process.env[envName]`
2. **web_fetch 的 Firecrawl 兜底（补丁 2）** —— 补丁代码里直接读 `process.env.FIRECRAWL_API_KEY`，有值就带 `Authorization: Bearer`，没值退回匿名档

免费档额度：1,000 credits/月，1 credit = 1 页 scrape，search 2 credits/10 条，10 次/分钟，2 并发。

---

*文档结束。有任何疑问，从第 1 章开始读。*
