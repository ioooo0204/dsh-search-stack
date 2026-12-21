# 隔离 profile 验收

> 当前独立插件请看 [Local Research](../research/README.md)。下文的 Union Search、ddg/http 和手动观测步骤适用于旧基线。独立插件用 `node verify/profile.mjs --profile <目录>` 自动读取最近的运行观测。

[旧版快速上手](https://github.com/ioooo0204/dsh-search-stack/blob/d22308a3564ee18cf7ee48994ced759416fd4350/docs/QUICKSTART.md) · [补丁状态与恢复](../patches/README.md) · [检索与抓取质量对照](../docs/benchmark/README.md)

这项检查只回答两个问题：目标 profile 的搜索包和补丁是否与审过的版本一致？本次运行的宿主是否真的按基线选择 provider？它**不启动 DSH、不改文件、不请求网页或模型、不读取凭据中心，不查账单**。不要把正在使用的 profile 或完整日志交给验收工具。

## 1. 先检查落盘代码

Node.js 22+，不安装其他依赖。在仓库根目录执行，把占位路径换成已配置的**独立测试 profile**：

```powershell
$profileDir = (Resolve-Path -LiteralPath 'C:\YOUR_TEST_PROFILE' -ErrorAction Stop).Path
node verify/profile.mjs --profile "$profileDir"
$LASTEXITCODE
```

先用 [补丁器](../patches/apply-search-patches.mjs) 的严格只读检查，再核对实际插件包的精确版本、注册 ID 与引擎清单。它不会执行安装的插件，也不会解析含私密字段的 profile YAML 或尝试自动合并。**没有运行时观测时，正确结果最多是 `unverified`，退出码 3**。不要用这个结果当作上线许可。

| 退出码 | 含义 | 下一步 |
|---|---|---|
| 0 `ready` | 落盘检查通过，且提供的近期观测全部符合受审基线 | 仅表示可以继续做获准的隔离验收，不是费用或可用性证明 |
| 1 `rejected` | 补丁、版本、证据格式、绑定或运行态检查出现明确冲突 | 停止，按固定检查名排查 |
| 2 | 参数无效 | 查看 `node verify/profile.mjs --help` |
| 3 `unverified` | 缺少观测、观测超过 15 分钟，或宿主未暴露需要的状态 | 重新启动隔离宿主，取完整的新观测 |

### 升级后只读检查

在仓库根目录运行 [doctor](doctor.mjs)，传入目标 profile 和桌面安装的 resources/app/dsh 两个目录。已安装 Local Research 时检查 7 个宿主包、网页组件版本一致性、直接依赖、安装指纹和源码一致性。versionChanged 表示磁盘版本与测试基准不同，需另查运行状态。只有旧方案才检查旧插件及补丁。检查通过返回 0，发现偏差返回 1，参数错误返回 2。不会执行插件或读取账单。

```powershell
npm.cmd run doctor -- --profile "$HOME\.dsh\profiles\desktop" --runtime "D:\deepseek\resources\app\dsh"
```

## 2. 从已经运行的独立宿主采集

适用于已有**可信、能拿到宿主上下文 `ctx` 的测试入口**。使用与当前项目匹配的 DSH 0.3.0-rc.2，隔离主目录、profile、配置和网络权限，不带生产环境变量、登录态或付费密钥。安装或更换补丁后务必重启；只改磁盘文件不能替换 Node 已加载的模块。

测试插件要声明 `export const inject = ["web", "settings"]`。在启动完成、Loader 已稳定后，由该测试入口导入 [runtime.mjs](runtime.mjs) 并执行一次：

```js
// 宿主中的 Node.js 代码；不是终端命令、浏览器脚本或公开 API。
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const probe = pathToFileURL(resolve(repoRoot, 'verify', 'runtime.mjs')).href
const { observe } = await import(probe)
const line = JSON.stringify(observe(ctx))
```

`repoRoot` 是此仓库的绝对路径，`ctx` 是该实例真实的宿主上下文。仅将 `line` 这一行原样存为本地 UTF-8 文件，例如 `observation.local.json`，不要保存或粘贴带其他信息的日志。文件应为普通文件、紧凑 JSON、最多 16 KiB，不要提交或分享。若没有可用的宿主入口，就保留 `unverified`；**不要凭 UI 或模板手填 `true`**，也不要为了采集去打开调试端口。

```powershell
node verify/profile.mjs --profile "$profileDir" --evidence .\observation.local.json
if ($LASTEXITCODE -ne 0) { throw '尚未通过隔离验收，停止' }
```

没有宿主时也可以人工检查实际启用的插件、搜索设置页选项与生效路由，定位问题，但这些信息不足以单独让自动检查通过。

## 3. 检查了什么

| 检查名 | 要求 |
|---|---|
| `patchState`、`packageAudit` | 安装的搜索包通过本项目严格检查，匹配受审版本、入口及引擎清单 |
| `webRows`、`hostedDisabled`、`versions` | Loader 中 `web`、`tool-web`、`web-fetch-http`、`web-search-free` 各自唯一且激活，宿主 Web/HTTP 包版本匹配，搜索包为 0.41.81；`web-search-deepseek`、`web-deepseek-api` 都明确停用 |
| `providerRegistry`、`providerPins`、`providerSelection` | 搜索注册 ID 和宿主有效选择都是 **`ddg`**。抓取注册表应有 `http` 以及插件附带的 `union-search`，选中 **`http`**。不能把抓取 ID 写进搜索栏 |
| `multiMode`、`activationGuards` | `ddg` 是插件的历史**宿主注册名**，插件内部 `provider` 仍为 **`multi`**。检查禁止系统搜索、旧配置迁移、自动恢复和浏览器接管等开关 |
| `engineFence`、`directEgress`、`fallback`、`platforms` | 66 个非准入引擎均禁用；可额外禁用部分准入项但至少剩一个。核对直连、空代理、回退及平台范围 |
| `packageBinding`、`expiredObservation`、`futureObservation`、`evidenceFormat` | 核对目标插件实际路径与文件元数据摘要、策略、观测时间和字段格式；不同安装或入口变更后重新采集 |

采集只从有效 Loader 行、宿主 `web`、包信息和 `settings.describe({ redactSecrets: true })` 提取固定判定。真实选择检查只调用该版宿主的本地选择器，不调用 `search()` 或 `fetch()`。读取不到必要信息的检查项保留未知；`listProviders()` 仅表示注册，**不表示可用或真的被选中**。该门槛针对纯 HTTP 基线，装了额外 provider（包括本地渲染分支）须另行验收。

**证据不是签名。** 工具不会主动连接进程，不能防止伪造观测、发现采集后所有热更新、证明内存中的代码没有缓存，或审计整机网络和账单。即使结果为 `ready`，也固定报告 `billingVerified: false`。配置、实例、插件或策略变动后，之前的结果一律作废。只有在成本和权限已确认时才做下一步在线验证。

## 4. 可重复验证与边界

`node --test verify/profile.test.mjs` 使用模拟的 Loader、settings 和 Web 服务验证状态分级、脱敏、两层 provider 选择、计费途径回归及文件绑定，不访问互联网。开发时还用经 npm 完整性校验的官方包，在隔离副本上应用补丁，结合实际条目名和**模拟运行态**检查了本工具的三个状态。这不是生产 DSH、在线搜索或账单实测。

版本依据：[DSH Web 0.3.0-rc.2](https://www.npmjs.com/package/@deepseek-ai/dsh-web/v/0.3.0-rc.2)、[应用引导包](https://www.npmjs.com/package/@deepseek-ai/dsh-app-boot/v/0.3.0-rc.2)、[基础 bundle](https://www.npmjs.com/package/@deepseek-ai/dsh-base/v/0.3.0-rc.2)、[Union Search 0.41.81](https://www.npmjs.com/package/dsh-union-search/v/0.41.81)。运行态检查用到了该版具体的 Loader 状态值与选择器实现，不保证跨版本通用。
