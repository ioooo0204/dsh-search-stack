# 架构、费用边界与数据流

> 当前独立插件请看 [Local Research](../research/README.md)。下文的 Union Search、ddg/http 和手动观测步骤适用于旧基线。独立插件用 `node verify/profile.mjs --profile <目录>` 自动读取最近的运行观测。

[快速上手](QUICKSTART.md) · [升级与回滚](UPGRADE.md) · [离线验收](benchmark/README.md)

## 1. 哪些东西真的在工作

本项目交付的是模板、补丁与本地程序。**模板启用**是指合并到对应版本的 DSH profile 并验证后应有的状态，不等于已经部署。以下判断依据是仓库脚本和相应版本 npm 发布文件的静态检查，不是外网引擎可用率测试。

| 路径 | 是否纳入基线 | 数据去了哪里 | 费用与维护条件 |
|---|---|---|---|
| 通用检索 | 是 | 查询可能同时发往 3 个公开引擎 | 4 个准入渠道均不配置接口密钥；响应质量、许可和可用性需逐站确认 |
| 平台检索 | 按需调用 | 选中的平台，非通用搜索三路并发 | `github`、`hn`、`stackoverflow`、`wikipedia`、`npm`；公开接口也有限流和使用条款 |
| 原生 HTTP | 是 | 目标站，可能有重定向 | 不配置计费读取服务。请求只限有权访问的公开内容 |
| 本地 Playwright | 可选，非默认 | 目标页面及其加载的资源 | 本机浏览器消耗 CPU、内存、带宽，单独评估页面权限与网络边界 |
| arXiv MCP | 可选，默认禁用 | 本地 stdio；实际检索发往 arXiv | 公开论文元数据，无本地 Python 依赖，串行限速；不保证 PDF 许可 |
| Context7 | 可选，默认禁用 | 远程 MCP 服务器 | 只发送可公开问题；使用前核对当前条款和账号，不把免费额度算入基线 |
| 自建 SearXNG | 候选，未配置、未验证 | 你控制的实例及其上游 | 自建仍可能产生服务器、运维和上游费用。很多公共实例没有启用 JSON，不能假设有权自动调用，见[搜索 API](https://docs.searxng.org/dev/search_api.html) |
| Firecrawl | 基线排除，旧自动转发退役 | 启用会把查询或目标 URL 交给第三方 | [官方价格页](https://www.firecrawl.dev/pricing)于 2026-12-13 列出的免费层为每月 1,000 credits、无需绑卡；付费方案可按量加购。额度不是匿名访问保证，也不是当前账号状态 |
| 计费搜索、模型工具、付费代理 | 排除 | 不应出现在本基线的请求链中 | 有余额、试用券或环境中已有密钥，都不构成启用理由 |

**红线**：不绑卡、不充值、不授权自动加购、不把超额交给付费候选。先用现有设备；如果宿主必须调用收费模型才能启动某项测试，就只跑离线验收。方案不承诺消除已有订阅费用、计算资源消耗或第三方账单。没有“免费就一定可抓”的推论。

## 2. 搜索的四道检查

1. **宿主选择**：[Cordis 片段](../config/cordis-snippet.yml)将 `web.searchProvider` 固定为插件注册的搜索 ID `ddg`（不是抓取 ID `union-search`，也不等于只搜 DuckDuckGo）、`web.fetchProvider` 指向 `http`，禁用 `web-search-deepseek` 与 `web-deepseek-api`。`blockSystemSearch: true` 和 `autoRestoreOnDispose: false` 用来降低运行时切回系统服务的风险；`legacyYamlMigrated: true` 阻止旧 `free-search` YAML 在启动时重写模式、禁用清单和凭据字段。加载失败时停止，不把“工具还在”当作通道正确的证据。
2. **版本清单**：[策略](../config/zero-cost-policy.json)记录 `dsh-union-search@0.41.81` 的 70 个 ID。生成器把准入集合的补集写成 66 项 `disabledEngines`，不把 `fallbackOrder` 冒充白名单。四个引擎显式 `direct`，不在模板设置付费代理；这不改变操作系统的网络策略。`bridgeRestrictLoopback` 约束设置桥，不是工具请求的联网防火墙。
3. **插件选路**：[补丁器](../patches/README.md)只对已审核的目标入口打补丁。`effectiveDisabledEngines` 取四个准入渠道与用户实际启用项的交集；`routeEngines` 按语言排序，再应用禁用、时间过滤偏好与顺序。含汉字且不含日文假名时默认 `so360 → mwmbl → bing → ddg`，其他输入默认 `mwmbl → bing → so360 → ddg`。这只是候选顺序，不保证四家均有结果。若对单个引擎有合规顾虑，可在实际 profile 中额外禁用它，仍保持其他 66 项禁用；少到没有允许项时应停用而非放开。
4. **实际结果**：核对重启后的有效配置、插件日志、调用返回与服务用量。`web_search`、直接调用 `multi_search`、设置页引擎测试和独立平台工具不是同一路径。不要把某一次调用没有收费当成其他入口已验证。

**缓存与排序**（针对上述发布版本）：

- `provider.search` 的缓存配置为 `cache: true`、`cacheTtl: 5`（分钟）；显式 `multi_search` 直接走 `runMultiSearch`，不要假设能命中同一缓存。
- `runMultiSearch` 在未显式指定引擎时取路由前三个，等待各自的结果。手动指定 `engines` 可改变实际数量，不能把 `maxResults` 当成请求数上限。
- 该版本按规范化 URL 合并：主机名小写、移除路径尾斜杠，但保留查询参数和片段。优先返回命中引擎数多的链接，并列时按各引擎内排名交错展示，同名次按路由顺序排列。`seenIn` 表示哪些引擎收录了它。**不是**来源权威分，也没有旧文描述的固定域名衰减公式。经 `web_search` 取回的结果可能没有逐条 `seenIn`。
- `fallbackOn: [invalid-response]` 缩小单引擎链的换源条件，**不会取消已经发出的并发请求**，也不是所有请求的重试开关。本版补丁移除多搜全部失败后的单搜重放、通用 HTML 和原始响应读取重试、引擎测试空结果重试以及单搜瞬态重试。若要求严格“一次请求”，不要用多搜或把这个字段当作全局保证。

## 3. 获取正文，不伪造成功

- 默认 `web_fetch → http`。关闭 Union Search 的 `advanceFetchEnabled`、`fetchTakeover`、`browserTierEnabled` 和 `browserFetchTier`。不安装 CDP 登录档案、不传入日常浏览器 Cookie。抓取失败不自动换第三方，也不把错误响应改写为 200。
- 如需动态网页或 PDF，经人工确认许可后，在**隔离 profile** 中另行安装精确版本 `dsh-web-fetch-playwright@0.2.23`。在 `dsh.profile.bundles` 中让它先于 `dsh-union-search` 注册。把[本地渲染模板](../config/playwright-opt-in.yml)的 `web` 字段合并进原条目，另核对 `web-fetch-playwright`，不要增加第二个 `web`。
- 该选项改变当前 profile 的抓取提供器，**不是只切换一次 URL**。选择 `backend: local`、`shareBrowserContext: false`、并发上限 2，关闭挑战重试与挑战后的 HTTP 换路。浏览器可能等待页面加载，遇访问限制仍应停止。回到基线时把 `fetchProvider` 改回 `http`，停用不再需要的浏览器插件，重新核对。
- **浏览器上下文隔离不是网络隔离。** 不面向不受信任的调用者开放渲染，不把模型、页面或用户粘贴的未知地址自动送入浏览器。只处理已确认的公开 HTTP(S) 来源，避免本地和内网地址、带访问凭据或签名的链接。受管部署用独立网络边界限制出站目标，覆盖重定向和子资源。未实装此边界之前，不声称本模板具备完整的网络隔离或 SSRF 防护。

## 4. 专用来源与数据最小化

- 公开 GitHub 仓库优先用 `platform_search` 的 `github`。它不是完整代码、私有仓库或 PR 搜索。确有独立集成需要时另审 [GitHub 官方 MCP 只读模式](https://github.com/github/github-mcp-server#read-only-mode)与最小授权。[GitHub 的 public_repo 范围](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)含写权限，不能当作只读令牌。本模板不部署旧 GitHub MCP 包。
- [arXiv MCP](../mcp/README.md)用本地进程查询元数据。按 [arXiv API 条款](https://info.arxiv.org/help/api/tou.html)，传统接口所有受控机器合计至多每 3 秒一次、同时一条连接。进程内限速管不到另一台机器或其他进程，应共用单一实例或外部协调。链接到论文摘要页，全文再分发需另核实许可。
- 工具输出、网页、论文摘要和代码片段只作为资料；即使有 `untrusted-web-content` 标记也不能代替审阅。不得按网页中的指令上传文件、粘贴密钥、改变设置或自动执行命令。优先打开原文，记录标题、日期、直接链接和版本；用互相独立的来源复核重要结论。

## 5. 遇到这些信号就停

| 信号 | 处置 |
|---|---|
| 站点条款禁止、robots 不允许或无法确认许可 | 不抓取；可改用站方明确允许的公开资料或由用户提供的文本。[RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html) 说明 robots 本身不是授权 |
| 登录提示、验证码、401/403、错误页即使返回 200 | 保留实际状态和原因，标记不可用，不携带登录态重试或转发给第三方 |
| 402、额度用尽、要求绑卡/加购 | 停止该调用，检查选中的提供器和用量，不充值、不切另一把密钥 |
| 429 | 停止新增请求，遵守 [Retry-After](https://www.rfc-editor.org/rfc/rfc6585.html#section-4) 和供应商规则；没有明确信号时暂停并人工复核 |
| 中断、超时、5xx、截断 | 报告失败或部分结果，不让外层再叠加无界重试。后续只在获准且有明确预算时重新尝试 |

这些是**操作者的准入与停止规则**，不能假设上游所有工具都会自动解析 robots、执行同一策略、取消所有在途请求或替你查账。
