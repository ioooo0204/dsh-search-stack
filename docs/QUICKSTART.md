# 快速上手（给 AI 或新接手的人）

**如果你只有 5 分钟，读这一份。**

---

## 这是什么

一套 DSH（DeepSeek Harness）的网页搜索与抓取配置，目标是**零成本做到免费生态上限**。

---

## 当前状态一句话

```
搜索: dsh-union-search 0.41.2（69 引擎，35 免 key）
抓取: dsh-web-fetch-playwright 0.2.23（含 Firecrawl 兜底）
垂直: context7 / github / arxiv 三个 MCP
补丁: 两个，自动化恢复
健康: ✅ 全部验证通过（2026-12-07）
```

---

## 三个必知事实

### 1. `node_modules` 里有两个文件被改了

```
dsh-union-search/lib/index.js          ← 改了 routeEngines() 的路由顺序
dsh-web-fetch-playwright/lib/index.js  ← 加了 Firecrawl 兜底（3 段）
```

**插件升级会覆盖它们。** 靠 `postinstall` 自动恢复。

### 2. 健康检查只有一条命令

```powershell
cd ~/.dsh/profiles/desktop
pnpm patch:search:check
```

两个 `[OK]` = 健康。`[FAIL]` = 插件结构变了，需要改补丁锚点。

### 3. `cordis.patch.yml` 会被插件改写

不是只读文件。6 个插件会写它。补丁器会拍快照到 `~/.dsh/patches/config-snapshots/`。

---

## 出问题先看这里

| 症状 | 最可能的原因 | 怎么查 |
|---|---|---|
| 搜索完全不能用 | 插件没加载 / 配置被改坏 | `pnpm patch:search:check` |
| 某引擎一直失败 | 免费配额耗尽（正常） | 加到 `disabledEngines` |
| `web_fetch` 抓不到某站 | 站点反爬 / 需要登录 | 先试 `advance_fetch` |
| MCP 不工作 | npx 路径问题 / 进程没起 | 见 README 第 12.4 节 |
| 补丁 `[FAIL]` | 插件内部结构变了 | 见 patches/README.md 末尾 |

---

## 千万别做的事

### ❌ 不要把付费引擎放进自动路由池

`deepseek-official` 按 token 计费，一次搜索可能上千 token。曾经一小时烧光 1 元。

### ❌ 不要假设 HTTP 4xx 会抛异常

playwright 把 403 当正常结果返回。判断失败要看 `statusCode`，不能只靠 `catch`。

### ❌ 不要把 `URL` 对象塞进工具返回值

宿主序列化会报 `value is not lossless JSON`。用 `url.toString()`。

### ❌ 不要在 YAML 双引号里写 Windows 路径

`\U` 会被当 Unicode 转义。用单引号。

### ❌ 不要在已有 `- insert:` 块里插新条目

会破坏 YAML 序列结构。追加独立顶层 `- insert:` 到文件末尾。

---

## 文件在哪

```
~/.dsh/
├── patches/
│   ├── apply-search-patches.mjs     补丁器（核心）
│   └── config-snapshots/            配置快照（自动）
├── mcp-servers/
│   └── arxiv-mcp.mjs                手写 arXiv MCP
└── profiles/desktop/
    ├── cordis.patch.yml             主配置（2310 行）
    ├── package.json                 依赖 + scripts
    └── node_modules/
        ├── dsh-union-search/lib/index.js          ← 被改
        └── dsh-web-fetch-playwright/lib/index.js  ← 被改
```

---

## 两个补丁在干什么

### 补丁 1：路由顺序

**原始**：中文查询 → `[bing, baidu, so360, aliyun, anysearch]`

问题：`firecrawl` / `keenable` 排不进前 3，实际只用 bing + so360。

**改成**：`[firecrawl, anysearch, keenable, bing, so360, baidu, aliyun]`

效果：`enginesUsed` 从 2 个变 3 个，且带跨引擎交叉验证。

### 补丁 2：Firecrawl 兜底

playwright 抓取失败（4xx）时，自动走 Firecrawl 匿名档重取。

效果：知乎从 403 变成 14560 字完整正文。

**两个关键点**（踩过坑）：
- 必须在 `retrieve()` 返回后按 `statusCode >= 400` 拦截，不能只写在 `catch` 里
- `url` 必须用 `url.toString()`，不能用 `URL` 对象

---

## 想加新东西

### 加一个搜索引擎

`dsh-union-search` 已支持 69 个。要加新的：

1. 在 `lib/engines/` 加引擎实现
2. 在 `lib/index.js` 的 `ALL_ENGINES` 注册
3. 加到 `routeHead` 数组（如果希望它被自动路由选中）

### 加一个 MCP

在 `cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: your-mcp-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      disabled: false
      config:
        serverName: your-name
        transport: stdio        # 或 http
        command: D:\Nodejs\node.exe     # 绝对路径！
        args: [ 'C:\path\to\server.js' ]
        toolCallTimeoutMs: 60000
        failOnStartupError: false
        reconnect: { enabled: true, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 5 }
```

### 加一个补丁

编辑 `apply-search-patches.mjs` 的 `PATCHES` 数组：

```js
{
    id: "your-patch-id",
    label: "说明这个补丁干什么",
    file: path.join(NM, "package-name", "lib", "index.js"),
    optional: true,
    marker: "唯一标记字符串",        // 出现即视为已在位
    find: `...原始代码（缩进用 \t）...`,
    replace: `...目标代码...`,
}
```

---

## 升级流程

```powershell
cd ~/.dsh/profiles/desktop

# 升级插件
pnpm update dsh-union-search
pnpm update dsh-web-fetch-playwright

# 验证补丁
pnpm patch:search:check

# 如果 FAIL，看 patches/README.md 末尾「锚点失效时的修法」
```

---

## 已知限制（免费拿不到）

| 限制 | 补上需要 |
|---|---|
| Google 稳定索引 | Google CSE（$5/1000 次） |
| 百度稳定索引 | 百度千帆 API key（免费 50 次/日） |
| 权威性评分 `authority` | DeepSeek 充值（5 元/1000 次） |
| 长摘要（600~800 字） | 同上 |
| 实时新闻 | Google News API |
| 稳定性保证 | 正式 API key |

**这 6 项是商业限制，不是配置问题。**

---

## 凭据现状

| 名称 | 位置 | 状态 |
|---|---|---|
| `DEEPSEEK_API_KEY` | `~/.dsh/.credentials.yaml` | ❌ 余额 -0.04，未使用 |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | `.credentials.yaml` + `cordis.patch.yml` | ✅ 有效 |
| `tinyfishApiKey` | `cordis.patch.yml` | ✅ |

**GitHub token 在配置文件里是明文**（MCP 的 `env` 不支持引用凭据中心）。分享配置前先撤销。

---

## 相关文档

| 文档 | 内容 |
|---|---|
| `README.md` | 完整技术档案（13 章 + 4 附录） |
| `patches/README.md` | 补丁逐行详解 + 锚点失效修法 |
| `mcp/README.md` | arXiv MCP 实现细节 + 测试方法 |
| `docs/PITFALLS.md` | 15 个坑的完整记录 |
| `config/cordis-snippet.yml` | 可直接粘贴的配置 |
| `config/mcp-snippet.yml` | 可直接粘贴的 MCP 配置 |
| `config/package.json` | 依赖清单模板 |
