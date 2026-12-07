# 升级指南

## 场景一：升级插件（最常见）

### 操作

```powershell
cd ~/.dsh/profiles/desktop

# 升级单个
pnpm update dsh-union-search
pnpm update dsh-web-fetch-playwright

# 或全部
pnpm update
```

`pnpm update` 结束时会跑根包的 `postinstall`，补丁自动重打（pnpm 没有 `postupdate` 这个生命周期，那一行是无效的，留着无害）。

### 验证

```powershell
pnpm patch:search:check
```

预期：
```
═══ DSH 搜索/抓取栈补丁 ═══
  [CONF] cordis.patch.yml
           （--check 模式，不快照）
  [OK  ] union-search-route-head
           已在位
  [OK  ] playwright-firecrawl-fallback
           已在位
```

### 如果报 FAIL

跳到「场景三」。

---

## 场景二：DSH 本体升级

### 会不会影响配置

**不会。** `cordis.patch.yml` 是用户配置层，DSH 本体升级不覆盖它。

### 需要注意

**1. 插件兼容性**

`dsh-union-search` 的 `package.json` 声明了兼容范围：

```json
"engines": { "dsh": ">=0.1.0-rc.2 <0.3.0-0" }
```

当前 DSH 是 `0.2.2-rc.5`，在范围内。

如果升到 `0.3.x`，需要：
```powershell
pnpm update dsh-union-search
```

**2. 插件可能改内部结构**

新版本可能改了 `routeEngines()` 或 `fetch()` 的代码，导致补丁锚点失效。

升级后**必做**：
```powershell
pnpm patch:search:check
```

**3. 配置文件可能被插件重写**

6 个插件会写 `cordis.patch.yml`。升级后检查：
```powershell
Select-String -Path ~/.dsh/profiles/desktop/cordis.patch.yml -Pattern "web-search-free" -Context 0,5
```

确认 `name: dsh-union-search` 还在。

### 从快照恢复

```powershell
# 看有哪些快照
Get-ChildItem ~/.dsh/patches/config-snapshots | Sort-Object Name -Descending

# 恢复最新一份
$latest = Get-ChildItem ~/.dsh/patches/config-snapshots | Sort-Object Name -Descending | Select-Object -First 1
Copy-Item $latest.FullName ~/.dsh/profiles/desktop/cordis.patch.yml -Force
```

---

## 场景三：补丁锚点失效（需要人工改）

### 判断

```powershell
pnpm patch:search:check
```

输出：
```
[FAIL] union-search-route-head
       锚点未找到（插件版本结构可能变了，需人工核对）
```

### 修法

**步骤 1：打开目标文件，找到对应函数**

补丁 1 的目标：
```powershell
Select-String -Path ~/.dsh/profiles/desktop/node_modules/dsh-union-search/lib/index.js `
  -Pattern "routeEngines|routeHead" -Context 0,20
```

补丁 2 的目标：
```powershell
Select-String -Path ~/.dsh/profiles/desktop/node_modules/dsh-web-fetch-playwright/lib/index.js `
  -Pattern "async fetch\(request" -Context 0,40
```

**步骤 2：读出当前代码结构**

比如补丁 1，新版本可能变成：

```js
const routeHead = isCJK(query) ? [
    "bing",
    "so360"
] : [
    "bing",
    "exa"
];
```

**步骤 3：更新 `apply-search-patches.mjs` 里的 `find`**

打开 `~/.dsh/patches/apply-search-patches.mjs`，找到对应补丁：

```js
{
    id: "union-search-route-head",
    // ...
    find: `...旧的代码...`,      // ← 改成新版本的实际代码
    replace: `...目标代码...`,   // ← 保持目标逻辑不变
}
```

**注意缩进**：`find` / `replace` 用 `\t` 表示 Tab，必须与源码完全一致。

**步骤 4：验证**

```powershell
pnpm patch:search:check   # 应该变 [TODO]
pnpm patch:search         # 实际打上
pnpm patch:search:check   # 应该变 [OK]
```

### 补丁 2 是多段的

如果只有某一段失效，只需改那一段的 `find`：

```js
{
    id: "playwright-firecrawl-fallback",
    steps: [
        { marker: "async function firecrawlFallbackFetch", find: "...", replace: "..." },  // 第 1 段
        { marker: "result?.statusCode >= 400", find: "...", replace: "..." },              // 第 2 段
        { marker: "await firecrawlFallbackFetch(url", find: "...", replace: "..." },       // 第 3 段
    ],
}
```

### 如果新版本已经内置了这些功能

检查插件 CHANGELOG：

```powershell
Get-Content ~/.dsh/profiles/desktop/node_modules/dsh-union-search/CHANGELOG.md | Select-Object -First 100
```

如果新版本已经：
- 把 `firecrawl` / `keenable` 提到路由头前面 → 删掉补丁 1
- 内置了 Firecrawl 兜底 → 删掉补丁 2

删补丁就是删 `PATCHES` 数组里对应的对象。

---

## 场景四：想加新的搜索引擎

### 前提

`dsh-union-search` 已支持 68 个引擎。先确认你要的引擎不在里面：

```powershell
Select-String -Path ~/.dsh/profiles/desktop/node_modules/dsh-union-search/lib/index.js `
  -Pattern "ALL_ENGINES\s*=" -Context 0,5
```

### 加引擎的步骤

**1. 写引擎实现**

在 `node_modules/dsh-union-search/lib/engines/` 加文件，参照现有引擎的结构：

```js
// lib/engines/your-engine.js
export async function searchYourEngine(query, options) {
    const url = `https://api.example.com/search?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
        headers: { "user-agent": "..." },
        signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return (data.results ?? []).map(r => ({
        title: r.title,
        url: r.link,
        snippet: r.description,
        score: r.relevance,       // 有就透传，用于融合排序
    }));
}
```

**2. 注册到 ALL_ENGINES**

在 `lib/index.js` 里加。

**3. 加到路由头（可选）**

如果你希望它被自动路由选中，加到 `routeHead` 数组。但这需要改源码——**补丁器可以帮你**：

在 `apply-search-patches.mjs` 的补丁 1 的 `replace` 里加上你的引擎。

**注意**：加引擎会改变补丁 1 的 `replace`，需要同步更新 `marker`。

### 更简单的方式

不改源码，直接在配置里指定引擎：

```yaml
- id: web-search-free
  name: dsh-union-search
  config:
    provider: your-engine-id
```

或在 `multi_search` 调用时显式指定：

```
multi_search query="..." engines=["your-engine-id", "firecrawl"]
```

---

## 场景五：想加新的 MCP

### 步骤

**1. 确定启动方式**

三种：
- `npx` 包 → 用绝对路径 `D:\Nodejs\npx.cmd`
- 本地包 → 用 `D:\Nodejs\node.exe` + 包的入口文件路径
- HTTP 服务 → 直接给 url

**2. 先手动测试能否启动**

stdio 类型：
```powershell
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "D:\Nodejs\node.exe"
$psi.Arguments = '"C:\path\to\server.js"'
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.UseShellExecute = $false
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}')
$p.StandardInput.Flush()
Start-Sleep -Seconds 5
$p.StandardOutput.ReadToEnd()
$p.StandardError.ReadToEnd()
$p.Kill()
```

http 类型：
```powershell
$body = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}'
Invoke-WebRequest -Uri "https://your-mcp-endpoint/mcp" -Method Post `
  -Headers @{"Content-Type"="application/json";"Accept"="application/json, text/event-stream"} `
  -Body $body -UseBasicParsing
```

**3. 追加到 cordis.patch.yml 末尾**

```yaml
- insert:
    - id: your-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      disabled: false
      config:
        serverName: your-name
        transport: stdio
        command: D:\Nodejs\node.exe
        args: [ 'C:\path\to\server.js' ]
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 5 }
```

**注意**：
- Windows 路径用**单引号**
- `command` 用**绝对路径**
- 每条写成独立的顶层 `- insert:`

**4. 验证 YAML**

```powershell
node -e "const yaml=require('js-yaml');const fs=require('fs');try{yaml.load(fs.readFileSync(process.env.USERPROFILE+'/.dsh/profiles/desktop/cordis.patch.yml','utf8'));console.log('OK')}catch(e){console.log('FAIL:',e.message)}"
```

**5. 重启 DSH，检查进程**

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "your-name" } | Select-Object ProcessId,CommandLine
```

---

## 场景六：想换成付费方案

### 能补上什么

| 缺失项 | 付费方案 | 成本 |
|---|---|---|
| 权威性评分 `authority` | DeepSeek Search API | 5 元/1000 次 |
| 长摘要 600~800 字 | 同上 | 同上 |
| 百度稳定索引 | 百度千帆 | 免费 50 次/日 |
| Google 稳定索引 | Google CSE | $5/1000 次，100 次/日免费 |
| 稳定性 | 各家的正式 key | 各家定价 |

### 怎么加

**DeepSeek Search API**（推荐，性价比最高）：

1. 充值到 https://platform.deepseek.com/
2. 确认 `DEEPSEEK_API_KEY` 在 `~/.dsh/.credentials.yaml`
3. 在配置里启用引擎：

```yaml
- id: web-search-free
  name: dsh-union-search
  config:
    provider: multi
    # 不要加到 disabledEngines
```

4. 把 `deepseek-tools` 加到路由头（需改补丁 1 的 `replace`）：

```js
const routeHead = isCJK ? [
    "deepseek-tools",    // ← 加这里
    "firecrawl",
    ...
] : [
    "deepseek-tools",
    "firecrawl",
    ...
];
```

**重要**：`deepseek-tools` 和 `deepseek-official` 共用同一个 key，同时用会双倍计费。插件有 `dedupeSameBilling` 机制会自动去重。

### 百度千帆

1. 注册 https://qianfan.cloud.baidu.com/ 拿 key
2. 存到 `~/.dsh/.credentials.yaml`：`BAIDU_API_KEY: ...`
3. 从 `disabledEngines` 移除 `baidu`（如果有）
4. 路由头已经包含 `baidu`

### Google CSE

1. 拿 API key 和 cx（搜索引擎 ID）
2. 配置：

```yaml
- id: web-search-free
  name: dsh-union-search
  config:
    googleCseApiKey: YOUR_KEY
    googleCseId: YOUR_CX
```

---

## 场景七：想降级 / 回滚

### 降级插件版本

```powershell
cd ~/.dsh/profiles/desktop
pnpm add dsh-union-search@0.41.1 --save-exact
pnpm patch:search:check
```

补丁锚点可能失效，看「场景三」。

### 恢复配置

```powershell
# 从快照
$latest = Get-ChildItem ~/.dsh/patches/config-snapshots | Sort-Object Name -Descending | Select-Object -First 1
Copy-Item $latest.FullName ~/.dsh/profiles/desktop/cordis.patch.yml -Force
```

### 完全卸载这套东西

```powershell
cd ~/.dsh/profiles/desktop

# 移除插件
pnpm remove dsh-union-search dsh-browser-cdp

# 移除自定义代码
Remove-Item ~/.dsh/patches -Recurse -Force
Remove-Item ~/.dsh/mcp-servers -Recurse -Force

# 清理配置（手动编辑 cordis.patch.yml）
# 删掉 web-search-free 条目
# 删掉三个 - insert: MCP 块
# 把 web.fetchProvider 改回 http

# 清理 package.json 的 scripts
```

**注意**：删掉后 `web_search` 会退回 DSH 默认的 `deepseek-official`，需要 `DEEPSEEK_API_KEY` 有余额。

---

## 升级检查清单

每次升级后逐项确认：

- [ ] `pnpm patch:search:check` 两个 `[OK]`
- [ ] `cordis.patch.yml` 里 `web-search-free` 的 `name` 还是 `dsh-union-search`
- [ ] `web` 条目的 `fetchProvider` 还是 `playwright`
- [ ] 四个 MCP 都启动了（`Get-CimInstance Win32_Process`）
- [ ] 跑一次 `multi_search`，看 `enginesUsed` 有 3 个引擎
- [ ] 跑一次 `web_fetch` 知乎，看是否 200
- [ ] 跑一次 `arxiv_search`，看是否返回论文
