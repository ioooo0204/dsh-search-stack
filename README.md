# DSH 搜索与抓取栈

目标：**不为搜索、抓取或回退调用花钱**，同时尽量找到可引用的原文。先用免密钥的公开来源搜索，再对获准的页面抓取正文。来源没结果可以明确返回空；遇到登录、拒绝、验证码或限流就停，不把 URL 交给外部服务重抓。

当前桌面方案使用 [Local Research 独立插件](research/README.md)，提供官方文档检索、公开网页搜索、跨来源摘录、扫描件识别、PDF 表格提取和可选本地资料库。升级、验收、监控与回退请从该指南进入。

这是一个**独立项目**：存放可检查的配置、补丁器、arXiv MCP 和验收工具。拉取仓库或运行测试不会把配置部署到 DSH，也不代表你正在运行的 profile 已关闭计费。

## 先在仓库根目录验证

Node.js 22 或更高版本，无需 `npm install`、API key、信用卡或运行中的 DSH。Windows 用 PowerShell：

```powershell
npm run verify
node docs/benchmark/compare.mjs --demo
```

第一条检查配置、文档链接和全部离线回归。第二条演示单引擎与多引擎的配对报告，输入是合成数据，不是线上测速。如果 PowerShell 阻止 `npm.ps1`，用 `npm.cmd` 替代 `npm`，不必放宽执行策略。

## 旧版可回退方案 · Union Search 和原生 HTTP

下面的表格、配置生成器与补丁器适用于旧基线。已切换 Local Research 的 profile 请勿重复覆盖这些配置。

| 需求 | 默认路径 | 边界 |
|---|---|---|
| 普通中英文检索 | `web_search` → 宿主提供器 `ddg` → Union Search 的 `multi` | 只让 `bing`、`so360`、`ddg`、`mwmbl` 进入通用路由；默认选前三个可用候选，**不是同时请求四个** |
| 比较来源 | `multi_search` | 看每条 `seenIn` 与失败原因；同一转载被多家收录，不代表独立证实 |
| GitHub 公开仓库、百科或软件包 | `platform_search` | 独立的平台列表，不需要 GitHub 写权限；公开仓库检索不等于全库代码搜索 |
| 普通公开页面 | `web_fetch` → DSH 原生 `http` | 先看真实状态、正文和截断标志；不再自动转发给 Firecrawl |
| 许可范围内的动态网页或 PDF | [本地 Playwright 选项](config/playwright-opt-in.yml) | 非默认；只用于人工确认的可信公开 URL，不共享日常登录会话 |
| 论文检索、查编号、摘要 | [arXiv MCP](mcp/README.md) | 按需启用，进程在本机、查询发往 arXiv；不是 PDF 全文下载器 |

**零付费的范围。** 这里只控制指定版本的 DSH 网页工具选路。不会替你支付或消除模型推理、已有订阅、电力、带宽、自建服务器、其他插件或第三方账户费用。免费额度不是无限用量，配置文件也不是总账单。不要给基线配置计费密钥、付费代理或自动充值。无法核实路径时，不发起请求。详见[架构与费用边界](docs/ARCHITECTURE.md)。

## 维护入口

| 现在要做什么 | 看这里 |
|---|---|
| 首次接手、确认 profile 是否能上线 | [快速上手](docs/QUICKSTART.md) · [隔离 profile 门槛](verify/README.md) |
| 从旧版双补丁、自动钩子和浏览器默认模式迁移 | [升级与回滚](docs/UPGRADE.md) |
| 找策略来源、改允许的引擎 | [策略 JSON](config/zero-cost-policy.json) → [生成器](config/policy.mjs) → [Cordis 片段](config/cordis-snippet.yml)，不要单改生成文件 |
| 合并 DSH 插件与扩展 | [profile 依赖示例](config/package.json) · [可选 MCP](config/mcp-snippet.yml)；别用仓库根 `package.json` 覆盖 profile |
| 确认补丁状态、安全迁移、回退 | [补丁器](patches/README.md) · [源码](patches/apply-search-patches.mjs) |
| 看到 402、429、空结果、截断、配置或 MCP 异常 | [排障与历史问题](docs/PITFALLS.md) |
| 判断改版有没有变好 | [20 道中英日公开题、配对比较与抓取烟测](docs/benchmark/README.md) |
| 查旧环境、变更原因及验证边界 | [项目记录](PROJECT-RECORD.md) |

## 旧基线适配与证据

2026-12-16 基线为 **DSH 0.3.0-rc.2**、**dsh-union-search 0.41.81** 和可选 **dsh-web-fetch-playwright 0.2.23**。70 个登记引擎中只允许 4 个，显式禁用 66 个，含新增的 `bing_browser`。本机通过了隔离宿主和桌面运行检查。插件上游未声明该宿主版本兼容，详见[版本与迁移边界](docs/UPGRADE.md)和[实测记录](PROJECT-RECORD.md)。

每次升级后使用只读检查，按实际安装位置传入 profile 与包含 `node_modules` 的桌面运行时目录。输出仅反映磁盘状态，运行检查另见[验收说明](verify/README.md)。

```powershell
npm.cmd run doctor -- --profile "$HOME\.dsh\profiles\desktop" --runtime "D:\deepseek\resources\app\dsh"
```

测试通过只说明仓库内契约符合预期，不能证明某个外站现在可访问、某版本宿主一定能加载或实际账单永远为零。升级前重新核对供应商、插件版本、注册状态与[验收结果](docs/benchmark/README.md)。
