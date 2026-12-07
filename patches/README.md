# 补丁详解

两个补丁都落在 `node_modules` 里。因为插件没有对外暴露这些配置项，只能改源码。

**核心问题**：`pnpm add` / `pnpm update` / DSH 插件页升级都会重装包目录，把改动冲掉。

**解决**：`apply-search-patches.mjs` + `postinstall` 钩子。

---

## 补丁 1：union-search-route-head

### 目标文件

```
~/.dsh/profiles/desktop/node_modules/dsh-union-search/lib/index.js
```

### 位置

第 7276 行，`routeEngines()` 函数内。

### 原始代码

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

### 打补丁后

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

### 为什么

`provider: multi` 只取路由头的前 3~4 个引擎。原顺序里 `firecrawl` / `keenable` 排不进去。

**实测：**
```
改前: enginesUsed: [bing, so360]
改后: enginesUsed: [firecrawl, anysearch, keenable]
```

原顺序的问题：
- `baidu` 需要 key（每日 50 次免费额度），无 key 时直接跳过
- `exa` 匿名经常 HTTP 429
- `tavily` 匿名有日配额，间歇 `daily_cap_reached`
- `bing` / `so360` 稳定但索引面窄

`firecrawl` / `anysearch` / `keenable` 是当前最稳定的三个免 key 源。

### 判断是否在位

```powershell
Select-String -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-union-search\lib\index.js" `
  -Pattern '"firecrawl",' -Context 0,3
```

应该看到 `firecrawl` 在 `routeHead` 数组的开头。

---

## 补丁 2：playwright-firecrawl-fallback

### 目标文件

```
~/.dsh/profiles/desktop/node_modules/dsh-web-fetch-playwright/lib/index.js
```

### 三段改动

#### 第 1 段：新增函数

**位置**：插在 `var PlaywrightFetchProvider = class {` 之前（第 61391 行附近）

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
					accept: "application/json",
					// 有 key 就带上，走付费档（1000 credits/月，10 次/分钟）；
					// 没有则退回匿名档，受共享 IP 限流（HTTP 429）。
					...process.env.FIRECRAWL_API_KEY ? { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` } : {}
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

#### 第 2 段：状态码拦截

**位置**：`async fetch(request, signal)` 方法内，`retrieve()` 调用处（第 61490 行附近）

**原始代码：**
```js
deadline.signal.addEventListener("abort", onAbort, { once: true });
try {
    return await this.retrieve(session, url, config, deadline);
} finally {
    deadline.signal.removeEventListener("abort", onAbort);
}
```

**改成：**
```js
deadline.signal.addEventListener("abort", onAbort, { once: true });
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

#### 第 3 段：catch 兜底

**位置**：同一方法的 `catch (error)` 块（第 61513 行附近）

**原始代码：**
```js
} catch (error) {
    throw translateError(error, deadline);
} finally {
    await closeSession(session);
    if (acquired) this.semaphore.release();
}
```

**改成：**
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
} finally {
    await closeSession(session);
    if (acquired) this.semaphore.release();
}
```

### 为什么（两个致命坑）

#### 坑 A：403 不抛异常

playwright 第 61637 行：

```js
const statusCode = finalResponse !== null && !(...) ? finalResponse.status() : 200;
```

403 被当作**正常结果**返回，不抛异常。所以只写在 `catch` 块里的兜底永远不触发。

必须在 `retrieve()` 返回后按 `statusCode >= 400` 拦截。

#### 坑 B：url 是 URL 对象不是字符串

`validateFetchUrl()` 第 61346 行：

```js
function validateFetchUrl(input) {
    // ...
    url = new URL(input);
    // ...
    return url;      // ← URL 对象
}
```

直接把 `url` 放进返回结果，宿主序列化时报：

```
Error: tool "web_fetch" returned invalid output: value is not lossless JSON
```

`JSON.stringify` 能过（它会把 URL 转成字符串），但宿主的严格序列化器判定非无损。

必须用 `url.toString()`。这也是源码里其他地方的既有写法（第 61692、61708 行）。

### 实测效果

```
改前: web_fetch https://zhuanlan.zhihu.com/p/2072845263497082828
      → HTTP 403, {"error":{"message":"您当前请求存在异常...","code":40362}}

改后: web_fetch https://zhuanlan.zhihu.com/p/2072845263497082828
      → HTTP 200, 14560 字完整正文
```

Firecrawl 匿名档单独测试：
```
HTTP 200
markdown 长度: 14560
超过 200 字门槛: true
```

### 判断是否在位

```powershell
$pw = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-web-fetch-playwright\lib\index.js"
Select-String -Path $pw -Pattern 'async function firecrawlFallbackFetch' -Quiet   # 第 1 段
Select-String -Path $pw -Pattern 'statusCode >= 400' -Quiet                        # 第 2 段
Select-String -Path $pw -Pattern 'catch \(error\) \{\s*try \{' -Quiet               # 第 3 段
```

三个都返回 `True` 才对。

> 第 3 段不要用 `await firecrawlFallbackFetch` 判断——第 2 段插入的代码里也有这一句，
> 会误判成"已在位"。用 `catch (error) { try {` 这个只属于第 3 段的组合串。

---

## 补丁器工作方式

### 文件

```
~/.dsh/patches/apply-search-patches.mjs
```

### 幂等判断

每个补丁有 `marker` 字段，出现在文件里就说明已在位。**按内容判断，不看版本号**，所以升到新版本也能重新打上。

多段补丁（如补丁 2）逐段判断：已在位的段跳过，缺失的段补上。

### 锚点失效时的行为

如果插件改了内部结构，`find` 匹配不到，补丁器输出：

```
[FAIL] union-search-route-head
       锚点未找到（插件版本结构可能变了，需人工核对）
```

并返回**退出码 1**。不静默失败。

### 备份机制

每次打补丁前自动备份：
```
index.js.bak-autopatch-20261207-210949-455
```

`--revert` 会找最新的 `.bak-autopatch-*` 还原。

### 配置快照

顺手给 `cordis.patch.yml` 拍快照，存在 `~/.dsh/patches/config-snapshots/`：
- 内容变动才存，未变则去重
- 保留最近 10 份
- 时间戳精确到毫秒（避免同秒多次修改互相覆盖）

---

## 补丁模板结构（如果锚点失效要改这里）

`apply-search-patches.mjs` 里每个补丁长这样：

```js
{
    id: "union-search-route-head",
    label: "union-search 路由优先级：把免费 keyless 引擎提到中文查询前面",
    file: path.join(NM, "dsh-union-search", "lib", "index.js"),
    optional: true,
    marker: '"firecrawl",\n\t\t"anysearch",\n\t\t"keenable",\n\t\t"bing",\n\t\t"so360"',
    find: `...原始代码...`,
    replace: `...目标代码...`,
}
```

多段补丁用 `steps` 数组：

```js
{
    id: "playwright-firecrawl-fallback",
    file: path.join(NM, "dsh-web-fetch-playwright", "lib", "index.js"),
    optional: true,
    marker: "firecrawlFallbackFetch",
    steps: [
        { marker: "async function firecrawlFallbackFetch", find: "...", replace: "..." },
        { marker: "result?.statusCode >= 400", find: "...", replace: "..." },
        { marker: "\t\t} catch (error) {\n\t\t\ttry {\n", find: "...", replace: "..." },
    ],
}
```

**锚点失效时的修法**：

1. 打开目标文件，找到对应函数
2. 读出当前代码结构
3. 更新 `find`（改成当前实际代码）
4. `replace` 保持目标逻辑不变（加上注释说明）
5. 跑 `pnpm patch:search` 验证

**注意缩进**：`find` / `replace` 里用 `\t` 表示 Tab，缩进必须与源码完全一致。
