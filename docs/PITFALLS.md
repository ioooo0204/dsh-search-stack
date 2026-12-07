# 踩坑全记录

按时间顺序。每个坑都记：**现象 → 根因 → 修法 → 教训**。

这份文档的价值：**避免重复踩**。

---

## 坑 1：1 元余额一小时内耗尽

### 现象

DeepSeek 账户余额从 1 元变成 **-0.04 元**。所有官方搜索调用返回：

```json
HTTP 402
{"error":{"message":"Insufficient Balance","type":"unknown_error"}}
```

### 根因

三个因素叠加：

1. `deepseek-official` 引擎在 `zhPool` / `enPool` 里
2. `multiMaxEngines: 0`（不限数量）导致**每次** multi 搜索都调用它
3. 它是**完整模型轮次**（`model: deepseek-flash`, `max_tokens: 4096`），按 token 计费，不是按次

12-07 11 时一小时内 **136 次成功调用**，每次几百 token，1 元很快就没了。

### 修法

移出 `zhPool` / `enPool`，`multiMaxEngines` 改为 4。

（换成 `dsh-union-search` 后这条配置结构已变，但原则不变：**付费引擎不能放在自动路由池里**）

### 教训

**按 token 计费的引擎，绝不能进自动路由。** 一次搜索可能触发上千 token。

---

## 坑 2：402 后仍反复调用 128 次

### 现象

余额已为负，日志显示仍持续请求 `deepseek-official` 128 次。

### 根因

`runEngineTest` 路径**不设冷却**。`applyFailureCooldown` 只在 `provider.search` 的 catch 中调用。

引擎测试工具绕过了冷却机制。

### 修法

换插件。`dsh-union-search` 有完整的失败分类：

```js
const FAILURE_CLASSES = ["quota", "auth", "bot-wall", "transient", "invalid-response", "unknown"];
```

`quota` 和 `auth` 触发进程级冷却，后续搜索直接跳过。

### 教训

**测试路径和生产路径要共用同一套错误处理。** 否则测试会把钱烧光。

---

## 坑 3：Bing 英文查询返回 0 条

### 现象

查询 `transformers attention mechanism` 返回空结果。

但同样查询在浏览器里正常。

### 根因

`looksRelevant()` 函数要求命中 **≥2 个不同词**：

```js
if (matched.size < 2) return false;   // 原代码
```

`transformers attention mechanism` 三个词，但页面标题只命中 1 个就被判为垃圾。

### 修法

放宽判定：

```js
// 改为
return enoughSources && titleHits > 0;
```

只要标题命中至少 1 个词就算相关。

### 验证

修后同样查询返回 6 条，回归测试 5/5 通过。

### 教训

**相关性过滤太严会把好结果也过滤掉。** 宁可放宽让模型自己判断。

---

## 坑 4：GitHub 页面 497KB 被截断成标题

### 现象

抓取 GitHub 仓库页，只返回一个标题，正文全丢。

### 根因

DSH 宿主的 `truncate-before-convert` 流程：

```
原始 HTML (497KB) → 先截断 → 再转 Markdown
```

截断发生在转换之前，所以转出来的只有开头一点点。

这是 DSH 的已知问题（upstream #161）。

### 修法

`dsh-union-search` 的 `advance_fetch` 在**插件侧**完成转换，直接返回 `kind: "text"`，绕开宿主的截断流程。

实测同一页面：
```
宿主 web_fetch:  497KB 原始 HTML → 截断 → 只剩标题
advance_fetch:   160KB Markdown 完整内容
```

### 教训

**大页面的处理要在正确的层做。** 这也成了换插件的主要理由之一。

---

## 坑 5：npx 在 DSH 工作目录下失效

### 现象

新加的三个 MCP 全部启动失败。日志：

```
Error: Cannot find module 'C:\Users\WIT_User\Desktop\dsh\1\node_modules\npm\bin\npm-prefix.js'
Error: Cannot find module 'C:\Users\WIT_User\Desktop\dsh\1\node_modules\npm\bin\npx-cli.js'
```

### 根因

`npx` 在工作目录 `C:\Users\WIT_User\Desktop\dsh\1` 下解析 npm 模块路径，那里没有 `node_modules/npm`。

DSH 启动 MCP 时把工作目录设成了当前会话目录，而不是全局 npm 目录。

### 修法

**方案 A**：用绝对路径

```yaml
command: D:\Nodejs\npx.cmd
```

**方案 B**：直接用 node + 本地包

```yaml
command: D:\Nodejs\node.exe
args: ['C:\Users\WIT_User\.dsh\profiles\desktop\node_modules\@modelcontextprotocol\server-github\dist\index.js']
```

最终两个方案都用了：playwright 用 A，github / arxiv 用 B。

### 教训

**Windows 上配置外部命令，永远用绝对路径。** PATH 在不同进程里可能不一样。

---

## 坑 6：arxiv-mcp-server 需要 Python 3.11/3.12

### 现象

```bash
$ npx -y arxiv-mcp-server
Error: Python 3.11 or 3.12 not found. Please ensure Python >=3.11,<3.13 is installed.

Troubleshooting:
1. Ensure Python 3.11 or 3.12 is installed
2. Try reinstalling: npm install -g arxiv-mcp-server
3. Or use Poetry directly: cd /path/to/arxiv-mcp-server && poetry install
```

### 根因

本机 Python 是 **3.14.7**：

```
Python 3.14.7
 -V:3.14 *        Python 3.14 (64-bit)
 -V:Astral/CPython3.12.13 CPython 3.12.13 (64-bit)
```

虽然有 3.12 通过 uv 管理，但包的检测逻辑找不到它。

### 修法

**放弃这个包，自己写。**

arXiv API 是公开 Atom XML，直接 HTTP 请求即可，不需要任何 Python 依赖。

写了 `~/.dsh/mcp-servers/arxiv-mcp.mjs`，8106 字节，纯 Node。

### 教训

**MCP 包不一定适合你的环境。** 遇到环境不兼容，直接看底层 API 能不能自己实现——很多时候比装依赖简单。

---

## 坑 7：YAML 里 Windows 路径用双引号报错

### 现象

```
YAMLException: expected hexadecimal character (2288:18)

 2288 |           [ "C:\Users\WIT_User\.dsh\profiles\de ...
-------------------------^
```

### 根因

YAML 双引号字符串里 `\U` 是 Unicode 转义序列的开头，后面必须是十六进制。

`C:\Users` 里的 `\U` 被当成转义序列，`sers` 不是合法十六进制。

### 修法

改单引号：

```yaml
args:
  [ 'C:\Users\WIT_User\.dsh\profiles\desktop\node_modules\@modelcontextprotocol\server-github\dist\index.js' ]
```

单引号里反斜杠是字面量，不转义。

### 教训

**YAML 里写 Windows 路径，一律用单引号。**

---

## 坑 8：`- insert:` 块内注释行破坏序列

### 现象

往已有的 `- insert:` 块里插新 MCP，YAML 报：

```
YAMLException: bad indentation of a sequence entry (2166:11)
```

### 根因

结构是这样的：

```yaml
- insert:
    - id: dsh-purge          ← 缩进 4
      name: dsh-purge
    - id: playwright-mcp-bridge
      name: ...
      config:
        reconnect: { ... }
    # 我加的注释          ← 缩进 4，破坏了序列
    - id: context7-mcp-bridge
      name: ...
```

YAML 解析器把注释行当成了序列的延续，导致下一行缩进判断错乱。

### 修法

**最终方案**：不在已有 insert 块里插，而是把新 MCP 写成**独立的顶层 `- insert:` 条目**，追加到文件末尾。

```yaml
# 文件末尾
- insert:
    - id: context7-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        ...

- insert:
    - id: github-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        ...
```

这样互不干扰，也不会破坏已有结构。

### 教训

**改 YAML 优先追加，不要插入。** 追加到末尾最安全。

---

## 坑 9：Firecrawl 兜底写在 catch 里不触发

### 现象

给 `dsh-web-fetch-playwright` 加了 Firecrawl 兜底，但 `web_fetch` 知乎仍然返回 403。

### 根因

playwright 第 61637 行：

```js
const statusCode = finalResponse !== null && !(...) ? finalResponse.status() : 200;
```

**403 被当作正常结果返回，不抛异常。**

所以只写在 `catch` 块里的兜底永远不执行。

### 修法

在 `retrieve()` 返回后按状态码拦截：

```js
const result = await this.retrieve(session, url, config, deadline);
if (result?.statusCode >= 400) {
    const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
    if (md && md.trim().length >= 200) return { ... };
}
return result;
```

### 教训

**HTTP 错误码不一定是异常。** 有的库把它当正常返回值。改代码前先确认错误路径走的是 throw 还是 return。

---

## 坑 10：`value is not lossless JSON`

### 现象

兜底逻辑触发了，但 `web_fetch` 报：

```
Error: tool "web_fetch" returned invalid output: value is not lossless JSON
```

### 根因

`validateFetchUrl()` 第 61346 行返回的是 **`URL` 对象**，不是字符串：

```js
function validateFetchUrl(input) {
    url = new URL(input);
    return url;      // ← URL 对象
}
```

我把这个 `URL` 对象直接放进了返回结果的 `url` 字段：

```js
return {
    url,             // ← URL 对象！
    statusCode: 200,
    body: { kind: "text", content: md },
    truncated: false
};
```

`JSON.stringify` 能过（它会把 URL 转成字符串），但宿主的**严格序列化器**判定为非无损 JSON。

### 修法

全部用 `url.toString()`：

```js
const md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
return {
    url: url.toString(),    // ← 字符串
    statusCode: 200,
    ...
};
```

这也是源码里其他地方的既有写法（第 61692、61708 行）。

### 教训

**看函数返回类型，不要假设。** `url` 这个变量名看起来像字符串，实际是 `URL` 对象。

---

## 坑 11：计划任务需要管理员权限

### 现象

```powershell
Register-ScheduledTask -TaskName "DSH-Search-Patch-Guard" ...
```

报错：

```
失败: 拒绝访问。
```

### 根因

注册系统级计划任务需要管理员权限。当前会话没有。

### 修法

放弃计划任务，改用 `postinstall` 钩子（用户级，无需提权）：

```json
{
  "scripts": {
    "postinstall": "node ../../patches/apply-search-patches.mjs"
  }
}
```

### 教训

**能用用户级钩子就别用系统级服务。** `postinstall` 更简单也更可靠。

---

## 坑 12：时间戳精度不够导致快照互相覆盖

### 现象

测试配置快照保留上限，连续制造 12 次变更，但只生成了 3 个文件。

### 根因

时间戳格式是 `yyyyMMdd-HHmmss`（秒级）。同一秒内多次修改，文件名相同，互相覆盖。

### 修法

加毫秒：

```js
return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
```

### 验证

修后连续 12 次变更：
```
已存 cordis.patch.yml.20261207-210242-167（共 1 份）
已存 cordis.patch.yml.20261207-210242-228（共 2 份）
...
已存 cordis.patch.yml.20261207-210242-835（共 10 份，清理 1 份旧档）
已存 cordis.patch.yml.20261207-210242-904（共 10 份，清理 1 份旧档）
```

最终 10 份，上限正确。

### 教训

**文件命名用时间戳，精度要够。** 秒级在自动化场景下不够。

---

## 坑 13：`FETCH_PIN_NEUTRAL` 白名单不含 playwright

### 现象

配置了 `fetchTakeover: true`，但 `web.fetchProvider` 一直是 `playwright`，没被接管。

### 根因

`dsh-union-search` 第 11070 行：

```js
const FETCH_PIN_NEUTRAL = [
    void 0,
    null,
    SHIPPED_METERED_FETCH_ID,   // "deepseek-fetch-api"
    FREE_FETCH_ID,              // "http"
    "union-search"
];
```

`"playwright"` **不在这个数组里**。

第 11078 行：

```js
if (fetchTarget !== null && FETCH_PIN_NEUTRAL.includes(previousFetch) && previousFetch !== fetchTarget) {
    ops.push({ op: "set", path: ["fetchProvider"], value: fetchTarget });
}
```

`previousFetch` 是 `"playwright"`，不在白名单，所以不接管。

### 修法

**这不是 bug，是特性。** 保持 `fetchProvider: playwright`，两者并存：

- `playwright` 提供 `web_fetch`（Readability + Cloudflare + PDF）
- `union-search` 提供 `advance_fetch`（独立工具，不冲突）

如果想让 union-search 接管 `web_fetch`，把 `fetchProvider` 改成 `http` 或删掉。

### 教训

**接管逻辑往往有白名单。** 配置了但没生效，先查源码的接管条件。

---

## 坑 14：`cordis.patch.yml` 会被插件改写

### 现象

以为是纯用户配置文件，不会被自动修改。实际上有 **6 个插件**会写它。

### 根因

文件头注释：

```yaml
# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries
```

它确实是用户配置层，但**运行时可写**。

会写它的插件：
```
@restregular/dsh-pocket
dsh-connect-workbuddy
dsh-purge               ← postinstall 插入行
dsh-union-search        ← 运行时 pin web.searchProvider / fetchProvider
dsh-windows-mcp         ← 机器写入（文件里有 "machine written" 注释）
dshmarket
```

实例：`dsh-purge` 每次 `pnpm install` 都会输出：

```
dsh-purge postinstall: dsh-purge: insert already in ...\cordis.patch.yml
```

### 修法

补丁器顺手给配置文件拍快照（保留 10 份）。

### 教训

**「用户配置」不等于「只读」。** 有插件写它，就要有快照机制。

---

## 坑 15：`pnpm remove` 会触发 postinstall

### 现象

执行 `pnpm remove arxiv-mcp-server`，补丁器自动跑了一遍。

### 根因

`pnpm remove` 也是 install 操作，会触发 `postinstall`。

### 修法

不用修，这是好事——删包时补丁自动恢复。

### 验证

```
$ pnpm remove arxiv-mcp-server
...
$ pnpm patch:search:check
  [OK  ] union-search-route-head
  [OK  ] playwright-firecrawl-fallback
```

补丁完好。

### 教训

**`postinstall` 覆盖的路径比想象中广。** add / remove / update / install 都触发。

---

## 坑 16：`${credential:REF}` 只开 `expandTemplates` 不够，还要 `inject: [credentials]`

### 现象

把 MCP 的明文 token 换成模板后，重启，GitHub MCP 整条消失，工具列表里没有 `mcp__github__*` 任何一项。日志只有一行：

```
github-mcp-bridge (@deepseek-ai/dsh-mcp-client): Error: MCP credential templates require a credentials provider
    at new McpTemplateBinding (.../dsh-mcp-client/lib/index.js:318:71)
```

### 根因

`mcp-client` 插件默认只声明了 `const inject = ["tools"]`（`lib/index.js:1401`），没声明 `credentials`。

模板解析时它调 `ctx.get("credentials")`，而 cordis 的 `ctx.get` 在默认 `strict = true` 下**只返回「提供者 fiber 当前 active」的服务**（`cordis/lib/index.js:1347-1356`）。没有 `inject` 声明时，`credentials` 服务对该 fiber 不可见，于是 `refs.size > 0 && ctx.get("credentials") === void 0` 成立，构造函数直接抛错。

注意这是**构造期同步抛错**，`failOnStartupError` 管不到——那条只处理连接阶段的失败。整条 MCP 不加载，连"重连中"都不会出现。

### 修法

条目上补 `inject`：

```yaml
- id: github-mcp-bridge
  name: "@deepseek-ai/dsh-mcp-client"
  disabled: false
  inject:
    - credentials
  config:
    expandTemplates: true
    env:
      GITHUB_PERSONAL_ACCESS_TOKEN: '${credential:GITHUB_PERSONAL_ACCESS_TOKEN}'
```

### 验证

重启后日志出现 `GitHub MCP Server running on stdio`，工具列表里有 26 个 `mcp__github__*`。

### 教训

**`ctx.get()` 不等于 `ctx.get(name, false)`。** 服务存在不代表当前 fiber 能拿到——`inject` 是可见性声明，不是可选的元数据。

---

## 坑 17：HTTP 传输写 `transport: http` 会整条静默不加载

### 现象

context7 MCP 一直没工作，但没有任何"连接失败"的提示。实际日志：

```
context7-mcp-bridge (@deepseek-ai/dsh-mcp-client): ValidationError: invalid config:
  - expected { transport?: "stdio", ... } | { transport?: "streamable-http", ... }
    but got {"serverName":"context7","transport":"http","url":"https://mcp.context7.com/mcp", ...}
```

### 根因

`Config` 是 `z.union([stdio, streamable-http])`，HTTP 那支写死了 `transport: z.const("streamable-http")`（`lib/index.js:1449`）。

`"http"` 不在枚举里，两个 union 分支都匹配不上，整个 config 校验失败。这是**加载期**的 schema 错误，不是连接错误，所以没有超时、没有重试、没有任何网络日志——插件根本没被激活。

### 修法

```yaml
transport: streamable-http
url: https://mcp.context7.com/mcp
```

### 验证

改完重启，工具列表里出现 `mcp__context7__resolve-library-id` 和 `mcp__context7__query-docs`。

### 教训

**"没报错"不等于"在运行"。** MCP 条目的加载失败只打一行 `dsh: warning: N entries did not activate`，很容易被后续日志淹没。启动后先数一遍工具前缀，比读日志可靠。

---

## 坑 18：Firecrawl 兜底写死了匿名请求，凭据中心里的 key 它读不到

### 现象

Firecrawl 匿名档被限流后，所有走兜底的抓取都失败：

```
HTTP 429
{"success":false,"error":"You've hit Firecrawl's keyless free tier rate limit...","reason":"credits","retry_after_seconds":75742}
```

把 `FIRECRAWL_API_KEY` 加进 `~/.dsh/.credentials.yaml` 的 `refs` 段，重启，**仍然 429**。

### 根因

两条完全独立的代码路径，只有一条查凭据：

- **union-search 的 firecrawl 搜索引擎**（`lib/index.js:10558` / `11227`）走 `resolveApiKey("FIRECRAWL_API_KEY", "firecrawlApiKey")`，最后回退到 `process.env`。加 key 就生效。
- **web_fetch 的 Firecrawl 兜底**（补丁 2 插入的 `firecrawlFallbackFetch`，`dsh-web-fetch-playwright/lib/index.js:61391`）请求头里只有 `content-type` 和 `accept`，**没有任何鉴权字段**。而且 `dsh-web-fetch-playwright` 的 `Config` schema（`lib/index.js:52-62`）里根本没有 key 字段，它的 `inject` 也只有 `["web"]`，拿不到 credentials 服务。

所以往凭据中心加 key，对兜底一点用都没有。

### 修法

给补丁里的请求头加上条件展开，从 `process.env` 取：

```js
headers: {
    "content-type": "application/json",
    accept: "application/json",
    ...process.env.FIRECRAWL_API_KEY ? { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` } : {}
},
```

注意这个写法的优先级是 `...(cond ? a : b)`。三种情况实测：

```
完全未设 : {"content-type":"application/json"}
空字符串 : {"content-type":"application/json"}
正常值   : {...,"authorization":"Bearer fc-real"}
```

没 key 时行为和以前完全一致，不会因为缺 key 报错。

key 放 `~/.dsh/.env`（不是 `.credentials.yaml`），因为 `loadLayeredEnv` 会把它物化进 `process.env`，两条路都能读到。

### 验证

```
[匿名]   HTTP 429   keyless free tier rate limit
[带 key] HTTP 200   {"success":true,"data":{"web":[...]}}
```

再确认 key 只可能来自 `.env`：

```
cordis.patch.yml 里有 firecrawlApiKey : False
cordis.patch.yml 里有 FIRECRAWL       : False
.credentials.yaml 里有 FIRECRAWL      : False
```

### 教训

**同一个第三方服务，插件里可能有两条互不相干的调用路径。** 配好一条不代表另一条生效。加 key 之前先 `grep` 一遍这个服务名在哪些文件出现，逐个确认鉴权字段。

---

## 总结：最贵的三个坑

按「浪费的时间 + 造成的损失」排序：

| 排名 | 坑 | 代价 |
|---|---|---|
| 1 | 坑 1：付费引擎进自动路由 | 真金白银，1 元一小时烧光 |
| 2 | 坑 9：错误码不抛异常 | 三轮重启才对，每轮都要用户手动重启 |
| 3 | 坑 10：URL 对象序列化 | 同上，且报错信息很隐晦 |

**共同的教训**：**改代码前先读源码确认行为，不要凭经验猜。**
