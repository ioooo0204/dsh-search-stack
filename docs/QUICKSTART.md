# 快速上手：先离线验证，再决定是否部署

> 当前独立插件请看 [Local Research](../research/README.md)。下文的 Union Search、ddg/http 和手动观测步骤适用于旧基线。独立插件用 `node verify/profile.mjs --profile <目录>` 自动读取最近的运行观测。

[仓库首页](../README.md) · [费用边界](ARCHITECTURE.md) · [旧版迁移](UPGRADE.md) · [故障定位](PITFALLS.md)

## 1. 在独立仓库里跑，不需要 DSH

从项目根目录打开 PowerShell。Node.js 22+ 即可；测试使用内置模块，无需为仓库安装第三方依赖。

```powershell
node --version
npm run verify
if ($LASTEXITCODE -ne 0) { throw '配置、链接或离线回归未通过' }
```

核验命令以 `config/zero-cost-policy.json` 为基准，确认生成结果与仓库的 `config/cordis-snippet.yml` 一致，再检查相对文档链接和回归测试。**不连接 DSH，不读取真实用户配置。**只想查一个模块：

```powershell
node --test config/policy.test.mjs
node --test patches/apply-search-patches.test.mjs
node --test mcp/arxiv-mcp.test.mjs
node --test docs/benchmark/score.test.mjs
```

试一下[评分器](benchmark/README.md)：`node docs/benchmark/score.mjs docs/benchmark/example.json`。输出 `synthetic` 表示合成样例，不是业务指标。

## 2. 预备隔离的 DSH profile（可选）

以下是**部署说明，不是仓库测试的一部分**。先使用独立测试 profile，不要把真实的凭据、浏览器档案、配置快照或含个人资料的目录复制进仓库。项目中没有 DSH 主程序，也不会代你创建 profile。

1. 确认 DSH 为 `0.3.0-rc.2`，该 profile 已启用网页工具。这个版本的 `standard`、`ptc`、`cordis` 预设与 `minimal` 不同，后者需要先确认 `tool-web` 是否实际启用。不要仅凭 UI 中有一个“搜索”菜单判定工具已注册。
2. 停止该 profile 下的 DSH。核对并备份原 `package.json`、锁文件、`cordis.patch.yml` 和自有脚本；保留原来的其他插件和条目。若是旧版双补丁或有自动安装钩子，先读[升级指南](UPGRADE.md)。
3. 对照 [config/package.json](../config/package.json)，只合并缺少的依赖、bundle 和需要的手动 scripts。**不是整份替换。** 对已经准备好的隔离 profile，如确需安装，先确认目标目录无旧自动钩子，再在该 profile 内用其包管理器安装精确版本 `pnpm add --save-exact dsh-union-search@0.41.81`。这是插件安装，会访问包仓库并更新该 profile 的依赖与锁文件；不要在本文档仓库执行。
4. 将[生成片段](../config/cordis-snippet.yml)里的五个顶层 ID 与当前有效 bundle 条目对齐。已有同 ID 的 patch 就更新原项，不重复追加。`config` 可能按整个对象替换，先核对需要保留的无关字段；**不要保留**旧搜索密钥字段、自定义付费路由、Cookie、代理、自动回退、浏览器会话或过期的 `fallbackOrder`。不确定的设置在隔离环境中先移除出基线，勿删除原 profile 的其他配置。

| 条目 ID | 最少要核对的值 |
|---|---|
| `web` | `searchProvider: ddg`、`fetchProvider: http` |
| `tool-web` | 显式设置 `disabled: false`，核对工具已加载 |
| `web-search-deepseek`、`web-deepseek-api` | 两条分别 `disabled: true` |
| `web-search-free` | 来自 `dsh-union-search`，不是旧 `dsh-free-search`；合并整个受审策略，不只改 `provider: multi` |

确认没有遗留的第二层 patch 覆盖这些值。生成片段用 ID 修改已有条目；它本身不会安装或注册插件。以仓库中的 [profile 示例](../config/package.json) 和 [Cordis 片段](../config/cordis-snippet.yml) 为准，不从历史记录复制配置。

## 3. 只读预检与显式应用

回到**仓库根目录**。下列示例以占位路径保护真实 profile；请把变量换成已核对的隔离 profile 绝对路径。无需在用户目录全局安装补丁器。

```powershell
$profileDir = (Resolve-Path -LiteralPath 'C:\YOUR_TEST_PROFILE' -ErrorAction Stop).Path
$upstream = Join-Path $profileDir 'node_modules\dsh-union-search'
npm run config:check -- --upstream "$upstream"
if ($LASTEXITCODE -ne 0) { throw '插件版本或引擎清单不一致，停止' }
node patches/apply-search-patches.mjs --profile "$profileDir" --check --strict
```

- 第一步核对上游版本、引擎顺序与搜索／抓取注册 ID，不执行插件源码，也不校验真实合并后的 YAML。
- 第二步是补丁状态检查。已就绪则不用再写入；仅当提示为**可迁移/待应用**、版本匹配且备份就绪时，才执行下方独立的写入步骤。遇到未知内容、版本不符、残缺补丁、缺少搜索插件或其他失败先停。未安装可选 Playwright 可跳过。
- `--strict` 检查的是补丁目标，**不是**零费用审计。脚本用途、状态与还原范围见[补丁说明](../patches/README.md)。

```powershell
# 此步骤会改目标 profile 中已核验的插件文件。先关闭 DSH 并复核上面的输出。
node patches/apply-search-patches.mjs --profile "$profileDir" --apply --strict
if ($LASTEXITCODE -ne 0) { throw '未完成应用，请保留现场并检查报告' }
node patches/apply-search-patches.mjs --profile "$profileDir" --check --strict
if ($LASTEXITCODE -ne 0) { throw '复检未通过，不要启用' }
```

若要使用示例 `pnpm run patch:search:check` 等快捷脚本，它们相对于 profile 的 `../../patches/apply-search-patches.mjs` 寻找补丁器。路径不匹配时直接用上面的仓库命令，不要用旧版同名脚本代替。

## 4. 重启后的验收

先检查插件激活记录、有效配置和工具列表，确认上面的四个 ID、选中的 provider、禁用项和脚本版本没有被重写。用 [profile 检查器](../verify/README.md) 对照同一隔离 profile 的脱敏运行态观测；只有落盘代码、没有运行态证据时会返回未验证（退出码 3），不要忽略。**不要靠实际调用付费引擎来验证它是否禁用。** 如果看不到有效提供器、加载失败或无法排除付费回退，先停用网页工具。

只有明确授权访问、条款允许、确定模型调用也不会造成额外支出时，再选少量公开样本。下面是工具参数示例，**不是 PowerShell 命令**：

| 工具 | 参数示例 | 检查 |
|---|---|---|
| `multi_search` | `{"query":"Rust Book What is Ownership moves","maxResults":3}` | 核查 `enginesUsed`、失败与跳过的渠道，结果能否指向官方原文 |
| `web_search` | `{"query":"MDN 跨源资源共享 CORS 预检请求","maxResults":3}` | 确认宿主提供器为 `ddg`，插件使用 `multi`；不硬性要求每条都有多源标记 |
| `web_fetch` | 给出一条你确认允许读取的公开 URL | 原生 `http`、真实状态、正文、截断标志，拒绝/限流不追抓 |
| `platform_search` | `{"platform":"github","query":"rust-lang rust","maxResults":2}` | 仅查看公开仓库，非 GitHub MCP |

如果要启用论文检索，`config/mcp-snippet.yml` 中的项默认都禁用。只合并 arXiv 的独立 `- insert:` 块，替换两处绝对路径（`node.exe` 和 [arxiv-mcp.mjs](../mcp/arxiv-mcp.mjs)），核对后再改该项 `disabled: false`。Windows 路径用单引号，`command` 可通过 `(Get-Command node.exe).Source` 取得。先离线验证 [MCP 测试](../mcp/README.md)，再看宿主工具是否出现。不要因为需要 arXiv 顺手启用其他服务。

动态页或 PDF 另见[本地渲染的启用边界](ARCHITECTURE.md)。运行中的真实 profile、访问权限、第三方可用性与费用必须单独核验。
