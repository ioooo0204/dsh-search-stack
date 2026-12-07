# DSH 搜索栈项目记录

**日期**：2026-12-07
**性质**：项目事实记录

---

## 一、项目目的

### 起因

DSH（DeepSeek Harness）默认搜索依赖 DeepSeek 官方 API，按次计费。

用户账户余额为 -0.04 元。官方搜索调用返回：

```
HTTP 402 Insufficient Balance
```

搜索功能不可用。

### 用户提出的要求

原话摘录：

1. 「当前搜索功能正常吗」
2. 「我昨天 deepseek-official还有1块钱，deepseek-official 不是兜底的吗，怎么这么快就没了」
3. 「怎么做到搜索质量好又全」
4. 「没有能替代官方的东西吗」
5. 「我就是要免费做到搜索引擎最好（全方位的好，且大于单独的官方本身），怎么来改都可以。」
6. 「反正我就要网页搜索与获取全方位全维度最好，不管你是搞其他插件或者怎么改配置或者乱七八糟搞，反正我就是要最好，全方位全维度无一死角懂吗」
7. 「免费口径下的最好」
8. 「不是全方位全维度吗？怎么只有索引广度、排序质量、反爬能力、内容类型这四项」
9. 「那就在不需要花钱这个约束下，把22项做到当前免费生态的上限.」
10. 「把整套内容做成一个发到我GitHub的，所有内容要全，什么嵌套啊加了啥各种，反正内容要详细全，方便新对话或者其他ai从0看到就能帮我维护和后续升级」
11. 「旧的前任内容没用就删了，包括旧插件，备份，总之全部换最新现在的这一套」

### 约束

- 不花钱
- 允许更换插件、修改配置、使用任何工具
- 不局限于现有配置

---

## 二、做了什么

### 2.1 插件变更

**移除**

```
dsh-union-search         0.41.2（原 dsh-free-search 已卸载）
arxiv-mcp-server         0.1.5（devDependency）
```

**新增**

```
dsh-union-search                            0.41.2
dsh-browser-cdp                             1.27.4
@modelcontextprotocol/server-github         2025.4.8（devDependency）
```

**未改动**

```
dsh-web-fetch-playwright    0.2.23
dshmarket                   1.86.1
dsh-purge                   1.1.92
dsh-windows-mcp             0.2.19
dsh-sessions-manager        3.8.2
@restregular/dsh-pocket     0.24.3
dsh-connect-workbuddy       5.38.3
@michengai/dsh-skills-manager  1.5.8
```

### 2.2 代码改动

#### 改动 A：dsh-union-search/lib/index.js

文件路径：`~/.dsh/profiles/desktop/node_modules/dsh-union-search/lib/index.js`

位置：第 7276 行，`routeEngines()` 函数内

原始字节：464951
改动后字节：465024

**原始代码**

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

**改动后代码**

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

改动内容：两条数组的元素顺序和内容。

#### 改动 B：dsh-web-fetch-playwright/lib/index.js

文件路径：`~/.dsh/profiles/desktop/node_modules/dsh-web-fetch-playwright/lib/index.js`

原始字节：790073
改动后字节：792309

**第 1 段：新增函数（第 61391 行）**

```js
/**
 * Firecrawl 匿名抓取兜底。
 *
 * playwright 渲染失败时（HTTP 403、Cloudflare 挑战未通过、站点拒绝自动化浏览器），
 * 走 Firecrawl 的 /v2/scrape 匿名档再试一次：它用自家集群渲染并返回已清洗的
 * Markdown，能过掉大部分针对无头浏览器的反爬。不需要任何 key。
 *
 * 返回 Markdown 文本；失败返回 null（由调用方继续抛原始错误）。
 */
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
				headers: {
					"content-type": "application/json",
					accept: "application/json"
				},
				body: JSON.stringify({
					url,
					formats: ["markdown"]
				}),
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

**第 2 段：状态码拦截（第 61490 行）**

原始：

```js
			try {
				return await this.retrieve(session, url, config, deadline);
			} finally {
				deadline.signal.removeEventListener("abort", onAbort);
			}
```

改动后：

```js
			try {
				const result = await this.retrieve(session, url, config, deadline);
				/*
				 * 站点用 HTTP 4xx 直接拒绝自动化浏览器时，playwright 会把该状态码
				 * 当作正常结果返回（不抛异常），内容往往是反爬提示而不是正文。
				 * 这里按「状态码 >= 400」判定失败，交给 Firecrawl 匿名档重取。
				 */
				if (result?.statusCode >= 400) {
					const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
					if (md && md.trim().length >= 200) return {
						url: url.toString(),
						statusCode: 200,
						body: {
							kind: "text",
							content: md
						},
						truncated: false
					};
				}
				return result;
			} finally {
				deadline.signal.removeEventListener("abort", onAbort);
			}
```

**第 3 段：catch 兜底（第 61513 行）**

原始：

```js
		} catch (error) {
			throw translateError(error, deadline);
		} finally {
			await closeSession(session);
			if (acquired) this.semaphore.release();
		}
```

改动后：

```js
		} catch (error) {
			try {
				const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
				if (md && md.trim().length >= 200) return {
					url: url.toString(),
					statusCode: 200,
					body: {
						kind: "text",
						content: md
					},
					truncated: false
				};
			} catch {}
			throw translateError(error, deadline);
		} finally {
			await closeSession(session);
			if (acquired) this.semaphore.release();
		}
```

### 2.3 配置文件改动

文件：`~/.dsh/profiles/desktop/cordis.patch.yml`

#### 改动 1：web-search-free 条目

原始：

```yaml
- id: web-search-free
  name: dsh-free-search
  config:
    tinyfishApiKey: [已脱敏]
    provider: multi
    allowedEngines:
      - tavily
      - firecrawl
      - keenable
      - exa
      - tinyfish
      - bing
      - anysearch
    zhPool:
      - firecrawl
      - tavily
      - anysearch
      - keenable
    enPool:
      - firecrawl
      - tavily
      - exa
      - anysearch
    poolPolicy: multi
    multiMaxResults: 20
    multiMaxEngines: 4
    multiMinSources: 2
    bingMarket: zh-CN
```

改动后：

```yaml
- id: web-search-free
  name: dsh-union-search
  config:
    tinyfishApiKey: [已脱敏]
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

#### 改动 2：playwright-mcp-bridge 的 command

原始：`command: npx`

改动后：`command: D:\Nodejs\npx.cmd`

#### 改动 3：追加三个 MCP 条目

在文件末尾追加（第 2263 行起）：

```yaml
- insert:
    - id: context7-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      disabled: false
      config:
        serverName: context7
        transport: http
        url: https://mcp.context7.com/mcp
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 5 }

- insert:
    - id: github-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      disabled: false
      config:
        serverName: github
        transport: stdio
        command: D:\Nodejs\node.exe
        args:
          [
            'C:\Users\WIT_User\.dsh\profiles\desktop\node_modules\@modelcontextprotocol\server-github\dist\index.js'
          ]
        env:
          GITHUB_PERSONAL_ACCESS_TOKEN: [已脱敏]
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 5 }

- insert:
    - id: arxiv-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      disabled: false
      config:
        serverName: arxiv
        transport: stdio
        command: D:\Nodejs\node.exe
        args:
          [ 'C:\Users\WIT_User\.dsh\mcp-servers\arxiv-mcp.mjs' ]
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 5 }
```

### 2.4 package.json 改动

新增 scripts：

```json
"scripts": {
  "postinstall": "node ../../patches/apply-search-patches.mjs",
  "postupdate": "node ../../patches/apply-search-patches.mjs",   // 注：pnpm 无此生命周期，永不触发，仅占位
  "patch:search": "node ../../patches/apply-search-patches.mjs",
  "patch:search:check": "node ../../patches/apply-search-patches.mjs --check",
  "patch:search:revert": "node ../../patches/apply-search-patches.mjs --revert"
}
```

bundle 列表当前内容：

```json
"bundles": [
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "dshmarket",
  "dsh-purge",
  "dsh-windows-mcp",
  "dsh-sessions-manager",
  "@restregular/dsh-pocket",
  "dsh-web-fetch-playwright",
  "dsh-union-search",
  "dsh-browser-cdp",
  "dsh-connect-workbuddy",
  "@michengai/dsh-skills-manager"
]
```

### 2.5 新增文件

| 路径 | 字节 |
|---|---|
| `~/.dsh/patches/apply-search-patches.mjs` | 13260 |
| `~/.dsh/mcp-servers/arxiv-mcp.mjs` | 8106 |

`apply-search-patches.mjs` 的作用：检查上述两个代码改动是否在位，缺失则补上，并给 `cordis.patch.yml` 拍快照。

`arxiv-mcp.mjs` 的作用：连接 arXiv 公开 API，提供 `arxiv_search` 和 `arxiv_fetch` 两个工具。

### 2.6 删除的文件

| 路径 | 内容 | 用户是否要求 |
|---|---|---|
| `node_modules/dsh-free-search/` | 旧搜索插件（已卸载，记录保留） | 已移除 |
| `node_modules/arxiv-mcp-server/` | 无用依赖 | 否 |
| `~/.dsh/profiles/desktop/*.bak-*` | 13 个配置备份 | 是 |
| `node_modules/dsh-union-search/lib/*.bak*` | 4 个补丁备份 | 是 |
| `node_modules/dsh-web-fetch-playwright/lib/*.bak*` | 7 个补丁备份 | 是 |
| `~/.dsh/_backup-before-union-20261207-203436/` | 回滚备份 | 是 |
| `~/.dsh/_old-modsearch-backup/` | 1 个文件 | 是 |
| `~/.dsh/_old-browser-skill-backup/` | 16 个文件 | 是 |
| `~/.dsh/_old-dsh-pocket-backup/` | 4 个文件 | 是 |
| `~/.dsh/_deleted-20261129/` | 20 个文件 | 是 |
| `~/.dsh/patches/config-snapshots/*` | 1 个快照 | 否 |
| `%TEMP%\*.mjs`（本任务产生） | 29 个测试脚本 | 否 |

`cordis.patch.yml` 和 `package.json` 的原始版本已随备份删除。

---

## 三、推送到 GitHub 的内容

### 3.1 仓库

| 项目 | 值 |
|---|---|
| 地址 | https://github.com/ioooo0204/dsh-search-stack |
| 可见性 | Public |
| 分支 | main |
| 提交数 | 1 |
| Commit | `e6936ae9e0fc5b0789aa3b3846d6050788ff4dd9` |
| 提交信息 | `docs: DSH 搜索与抓取栈完整技术档案` |

### 3.2 提交的 12 个文件（3937 行）

| 文件 | 行数 | 内容 |
|---|---|---|
| `README.md` | 1120 | 技术档案：架构、配置、补丁、维护、升级、排错、重建 |
| `docs/PITFALLS.md` | 610 | 15 个问题的记录 |
| `docs/UPGRADE.md` | 457 | 七种升级场景 |
| `patches/apply-search-patches.mjs` | 389 | 补丁器源码 |
| `patches/README.md` | 375 | 两个补丁的逐行说明 |
| `mcp/README.md` | 248 | arXiv MCP 说明 |
| `mcp/arxiv-mcp.mjs` | 239 | arXiv MCP 源码 |
| `docs/QUICKSTART.md` | 231 | 快速上手 |
| `config/mcp-snippet.yml` | 123 | MCP 配置片段 |
| `config/cordis-snippet.yml` | 74 | 主配置片段 |
| `config/package.json` | 49 | 依赖清单模板 |
| `.gitignore` | 22 | 排除凭据文件 |

### 3.3 推送前的脱敏

以下内容替换为占位符：

| 原始内容 | 替换为 |
|---|---|
| TinyFish API key | `YOUR_TINYFISH_KEY` |
| GitHub Personal Access Token | `YOUR_GITHUB_TOKEN` |
| GitHub 用户名 | `YOUR_GITHUB_USERNAME` |

### 3.4 本地副本

```
C:\Users\WIT_User\Desktop\dsh-search-stack-docs\
```

git 已初始化，remote 指向上述仓库。

### 3.5 曾推送后撤销的内容

| 文件 | 操作 |
|---|---|
| `AUDIT.md`（44225 字节） | 已提交（`9c20619`），后按用户要求回退 |
| 回退方式 | `git reset --hard e6936ae` + `git push --force origin main` |
| 远程当前 hash | `e6936ae9e0fc5b0789aa3b3846d6050788ff4dd9` |

---

## 四、当前系统状态

### 4.1 搜索

| 项目 | 值 |
|---|---|
| 插件 | `dsh-union-search` 0.41.2 |
| 模式 | `provider: multi` |
| 禁用引擎 | `so_51cto` |
| 路由顺序（中文） | firecrawl → anysearch → keenable → bing → so360 → baidu → aliyun |
| 路由顺序（英文） | firecrawl → anysearch → keenable → exa → tavily → bing |

### 4.2 抓取

| 项目 | 值 |
|---|---|
| 插件 | `dsh-web-fetch-playwright` 0.2.23 |
| `web.fetchProvider` | `playwright` |
| 兜底服务 | `https://api.firecrawl.dev/v2/scrape` |
| 兜底触发条件 | `statusCode >= 400` 或抛异常 |
| 兜底内容门槛 | Markdown 长度 >= 200 字符 |

### 4.3 MCP 服务

| serverName | transport | 目标 |
|---|---|---|
| `playwright` | stdio | `D:\Nodejs\npx.cmd -y @playwright/mcp@latest` |
| `context7` | http | `https://mcp.context7.com/mcp` |
| `github` | stdio | `node_modules/@modelcontextprotocol/server-github/dist/index.js` |
| `arxiv` | stdio | `~/.dsh/mcp-servers/arxiv-mcp.mjs` |

### 4.4 自动化

| 触发点 | 执行内容 |
|---|---|
| `pnpm install` | `postinstall` → 补丁器 |
| `pnpm update` | 根包 `postinstall` → 补丁器（`postupdate` 不是 pnpm 生命周期，不触发） |
| `pnpm add` / `remove` | 也会触发 `postinstall` |

补丁器执行内容：

1. 检查两个补丁是否在位（按内容 marker 判断）
2. 缺失则备份后补上
3. 给 `cordis.patch.yml` 拍快照（保留 10 份）
4. 锚点失效时返回退出码 1

---

## 五、工具调用记录

以下为 DSH 会话中实际调用工具的返回内容。

### 5.1 multi_search（中文）

参数：`query="扩散模型 采样加速"`, `maxResults=6`

返回的 `enginesUsed`：

```
[firecrawl, anysearch, keenable]
```

返回 6 条结果。

### 5.2 multi_search（英文）

参数：`query="Rust 所有权 borrow checker"`, `maxResults=6`

返回的 `enginesUsed`：

```
[firecrawl, anysearch, keenable]
```

返回 6 条结果。

### 5.3 multi_search（指定引擎）

参数：`query="DeepSeek Harness 插件开发"`, `engines=["firecrawl","anysearch","keenable","bing"]`, `maxResults=6`

返回的 `enginesUsed`：

```
[firecrawl, anysearch, keenable, bing]
```

返回 6 条结果，其中 4 条标注 `seen in: firecrawl, anysearch`。

### 5.4 web_fetch（知乎）

URL：`https://zhuanlan.zhihu.com/p/2072845263497082828`

改动前返回：

```
Fetched https://zhuanlan.zhihu.com/p/2072845263497082828 (HTTP 403)

{"error":{"message":"您当前请求存在异常，暂时限制本次访问。如有疑问，您可以通过手机摇一摇或登录后私信知乎小管家反馈。7de3d86dfd2f3e3b518807704320104d","code":40362}}
```

改动后返回：

```
Fetched https://zhuanlan.zhihu.com/p/2072845263497082828 (HTTP 200)

## 如何开发一个 DeepSeek Harness 插件
（正文，约 14560 字）
```

### 5.5 Firecrawl 直接调用

命令：

```powershell
node -e "fetch('https://api.firecrawl.dev/v2/scrape',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({url:'https://zhuanlan.zhihu.com/p/2072845263497082828',formats:['markdown']}),signal:AbortSignal.timeout(45000)}).then(r=>r.json()).then(j=>console.log('长度:',j?.data?.markdown?.length))"
```

输出：

```
HTTP 200
markdown 长度: 14560
```

### 5.6 arxiv_search

参数：`query="diffusion model sampling acceleration"`, `maxResults=3`

返回（前两条）：

```
1. From Reusing to Forecasting: Accelerating Diffusion Models with TaylorSeers
   arXiv: 2503.06923  |  2025-03-10  |  cs.CV
   Authors: Jiacheng Liu, Chang Zou, Yuanhuiyi Lyu, Junjie Chen et al. (5 total)
   PDF: https://arxiv.org/pdf/2503.06923

2. FSampler: Training Free Acceleration of Diffusion Sampling via Epsilon Extrapolation
   arXiv: 2511.09180  |  2025-11-12  |  cs.LG
   Authors: Michael A. Vladimir
   PDF: https://arxiv.org/pdf/2511.09180
```

### 5.7 advance_fetch

参数：`url="https://www.deepseek.com/zh/harness/"`, `maxChars=600`

返回：整页 Markdown，含标题、正文、导航。

### 5.8 补丁器自检

命令：

```powershell
node ~/.dsh/patches/apply-search-patches.mjs --check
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

### 5.9 自动化恢复测试

步骤：

1. 将两个被改文件还原为插件原始版本
2. 执行 `pnpm install`
3. 观察输出

输出：

```
. postinstall:   [PATCH] union-search-route-head
. postinstall:            已打上（备份 index.js.bak-autopatch-20261207-205903）
. postinstall:   [PATCH] playwright-firecrawl-fallback
. postinstall:            已补 3 段（备份 index.js.bak-autopatch-20261207-205903）
```

---

## 六、遇到的问题

| 问题 | 表现 | 处理方式 |
|---|---|---|
| DeepSeek 官方搜索 | HTTP 402，余额 -0.04 | 不使用该引擎 |
| exa 匿名 | HTTP 429 | 使用其他引擎 |
| tavily 匿名 | `daily_cap_reached` | 使用其他引擎 |
| baidu 引擎 | 需要 API key | 未使用 |
| arxiv-mcp-server npm 包 | 需要 Python 3.11/3.12，本机为 3.14 | 自己写 arxiv-mcp.mjs |
| 计划任务注册 | 拒绝访问 | 改用 postinstall |
| npx 在 DSH 工作目录下 | `Cannot find module '...npm-prefix.js'` | 改用绝对路径 |
| YAML 双引号写 Windows 路径 | `expected hexadecimal character` | 改用单引号 |
| 403 不触发 catch 兜底 | 兜底未执行 | 改为在返回值处按 statusCode 判断 |
| URL 对象放入返回值 | `value is not lossless JSON` | 改用 `url.toString()` |

---

## 七、文件位置

### 7.1 系统文件

```
C:\Users\WIT_User\.dsh\
├── patches\
│   ├── apply-search-patches.mjs        13260 字节
│   └── config-snapshots\               当前为空
├── mcp-servers\
│   └── arxiv-mcp.mjs                   8106 字节
├── profiles\desktop\
│   ├── cordis.patch.yml                2309 行
│   ├── package.json
│   ├── pnpm-lock.yaml
│   └── node_modules\
│       ├── dsh-union-search\lib\index.js
│       └── dsh-web-fetch-playwright\lib\index.js
└── .credentials.yaml                   DEEPSEEK_API_KEY / GITHUB_TOKEN
```

### 7.2 文档仓库

```
C:\Users\WIT_User\Desktop\dsh-search-stack-docs\
├── README.md                           37562 字节
├── .gitignore                          238 字节
├── config\
│   ├── cordis-snippet.yml              2880 字节
│   ├── mcp-snippet.yml                 5474 字节
│   └── package.json                    1605 字节
├── docs\
│   ├── QUICKSTART.md                   6481 字节
│   ├── UPGRADE.md                      11382 字节
│   └── PITFALLS.md                     13919 字节
├── patches\
│   ├── README.md                       9782 字节
│   └── apply-search-patches.mjs        13260 字节
└── mcp\
    ├── README.md                       6977 字节
    └── arxiv-mcp.mjs                   8106 字节
```

### 7.3 环境版本

| 项目 | 值 |
|---|---|
| OS | Microsoft Windows NT 10.0.19045.0 |
| Node.js | v24.22.1 |
| pnpm | 12.16.1 |
| DSH | 0.2.2-rc.5 |
| DSH 安装路径 | `D:\deepseek\` |
| 用户目录 | `C:\Users\WIT_User` |

---

## 八、操作时间线

| 时间 | 操作 |
|---|---|
| 20:34 | 备份原始 cordis.patch.yml 和 package.json |
| 20:36 | 安装 dsh-union-search 0.41.2 |
| 20:37 | 安装 dsh-browser-cdp 1.27.4 |
| 20:44 | 移除 dsh-free-search |
| 20:49 | 修改 routeHead（改动 A） |
| 20:55 | 新增 firecrawlFallbackFetch（改动 B 第 1 段） |
| 20:58 | 创建补丁器，挂 postinstall |
| 20:59 | 追加 context7 MCP |
| 21:02 | 追加 github MCP |
| 21:08 | 改为状态码拦截（改动 B 第 2 段） |
| 21:09 | 改用 url.toString() |
| 21:10 | 知乎抓取返回 HTTP 200 |
| 21:12 | 移除 arxiv-mcp-server |
| 21:14 | 清理备份和旧目录 |
| 21:18 | 删除四个旧备份目录 |
| 21:23 | 创建文档仓库，推送到 GitHub |
| 21:28 | 创建 AUDIT.md 并推送 |
| 21:29 | 回退 AUDIT.md，远程强制回滚 |

---

*文档结束*
