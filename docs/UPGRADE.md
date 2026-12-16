# 迁移、核验与回滚

> 当前独立插件请看 [Local Research](../research/README.md)。下文的 Union Search、ddg/http 和手动观测步骤适用于旧基线。独立插件用 `node verify/profile.mjs --profile <目录>` 自动读取最近的运行观测。

[快速上手](QUICKSTART.md) · [补丁器契约](../patches/README.md) · [故障定位](PITFALLS.md)

不要在真实 profile 里先跑 `pnpm update` 再看结果。先审计候选版本、准备隔离副本、保留可用版本与配置，再考虑上线。**本文步骤不是自动部署脚本。**

## 2026-12-16 的版本边界

- 本次验证 DSH `0.3.0-rc.2` 与 Union Search `0.41.81`。插件清单只列到 `0.3.0-rc.1` 实验支持。本机含 DSH Purge 修改，不能推断其他安装完全相同。
- 新版增加 `bing_browser`，需使用 70 项清单和新版补丁。保留 `0.41.2`、`0.41.3` 的 69 项清单审计和补丁回退能力；旧插件无法通过新版宿主验收。其他版本必须重新检查原始发布文件。
- 新版宿主同时暴露 configure 与旧 register 时，优先走 configure，避免旧接口再次解析被冻结的 engineEgress 字典。升级后可先运行 [doctor](../README.md) 定位版本、依赖、钩子和补丁漂移。
- 如果保留 Playwright bundle，需在 HTTP 基线下将 `web-fetch-playwright` 条目标为 `disabled: true`。切换可选渲染时显式重新启用它。独立的搜索回退插件也要单独停用并核对注册表。

## 从 2026-12-07 版迁移

| 历史设计 | 现在的处理 |
|---|---|
| 把有试用额度或匿名入口的服务优先放进路由头 | 版本化清单显式禁用其余渠道，另由补丁在通用引擎选择处限制范围 |
| Playwright 默认抓取，错误结果可能经外部服务改写 | 默认原生 HTTP；选择本地渲染须独立配置。完整可识别的旧转发补丁会退役，不把访问拒绝改成成功 |
| `postinstall` 自动改写依赖、`postupdate` 占位 | 改为手动检查、应用、还原；不要给旧自动钩子换一个脚本后就当迁移完毕 |
| 每次应用都保存配置副本 | 默认不拍配置快照。明确需要才选 `--apply --snapshot`，快照**是明文** |
| 多个外部 MCP 自动启动，运行时下载工具 | 本版只示范 arXiv 与 Context7，均默认禁用；按目的逐一开启，不自动下载安装包，不需要 GitHub 写权限 |

### 操作顺序

1. **暂停与备份。** 停止待迁移 profile 的 DSH 和包管理器。记录宿主、Node、插件版本，单独保存 `package.json`、锁文件、`cordis.patch.yml`、补丁器和本地定制。记录每份文件来自哪个 profile 与时间点。不要复制登录态或把含密钥的快照放进仓库。
2. **先解除旧钩子。** 只移除原来调用旧搜索补丁器的 `postinstall` 片段与无用途的 `postupdate`；其他生命周期命令保留。核查脚本和快捷命令实际指向哪个文件。替换同名文件前留存独立备份。别在确认前触发依赖安装。
3. **按 ID 合并。** 按[快速上手](QUICKSTART.md)合并最小依赖、受控配置和必要的本地脚本。旧有 `name: dsh-free-search` 不会因保留 `id: web-search-free` 就变成新插件；确认最终条目由 `dsh-union-search` 提供。本模板将 `legacyYamlMigrated` 设为 `true`，不自动导入旧 `free-search` YAML；仍须检查有效配置。旧的已启用 MCP 条目、密钥字段、付费代理、扩展档案不会因本仓库更新自动失效。停用这些自动路径，勿改别的应用仍在用的凭据。
4. **分两步预检。** 核对插件登记清单，再检查已安装代码是否可识别。下例都在仓库根执行，先把占位符换成隔离 profile 目录：

```powershell
$profileDir = (Resolve-Path -LiteralPath 'C:\YOUR_TEST_PROFILE' -ErrorAction Stop).Path
$pkg = Join-Path $profileDir 'node_modules\dsh-union-search'
npm run config:check -- --upstream "$pkg"
if ($LASTEXITCODE -ne 0) { throw '版本或清单未核准' }
node patches/apply-search-patches.mjs --profile "$profileDir" --check --strict --json
```

| 结果 | 决策 |
|---|---|
| `ok`；可选 Playwright 未装为 `skip` | 不必重复修改文件；继续看实际配置 |
| `todo`，且没有 `fail` | 已识别、待应用。确认目标和备份后才进入写入步骤 |
| `fail`、参数错误、来源不明 | 停止，不自动重试或替换哈希。先核对路径、版本、定制和写锁 |

退出码 1 可能是待应用，也可能是失败，不能仅凭退出码自动执行 `--apply`。`--strict` 要求搜索插件在位；选装的 Playwright 一旦存在也须通过校验。`--json` 只改变展示，不改变退出码。

5. **显式应用与复检。** 用[快速上手中的写入步骤](QUICKSTART.md)执行 `--apply --strict`，再 `--check --strict`。支持的旧目标是仓库 `e5fd8c4` 对相应版本生成的完整补丁产物，不是任何带相似注释的文件。更早版本、半打补丁和本地修改都可能被拒绝。保留这些修改，按独立功能逐项审查；需要恢复时先用锁定依赖在干净的测试 profile 重建。
6. **验证后再切换。** 运行 `npm test`。启动独立 profile，检查激活失败日志、有效 provider、工具列表和允许的引擎。只在权限及费用明确时按[固定题集](benchmark/README.md)做少量对照。出现收费路径、错误页伪成功、未知网络去向或基线功能明显退化就不切换。

## 换插件版本、宿主或允许清单

版本变更不能只改 `package.json`。把候选 npm 包解压到独立审查目录，先看包名、精确版本、入口、发布完整性和变更说明，不执行未审核脚本。

- **搜索**：对照 `ALL_ENGINES`、`BROWSER_TIER_ENGINES`、`effectiveDisabledEngines`、`routeEngines`、`runMultiSearch`、`provider.search`、`runEngineTest`。核对新增渠道、显式选择、设置页测试、缓存、超时、失败重试、凭据读取、网络及费用。上游有新增 ID 时旧禁用清单可能漏项，默认拒绝升级。
- **抓取**：核对 `http` 是否仍是原生提供器、是否改变登录态处理、出站目标、重定向、正文大小与截断语义。选装渲染还要核对 `backend`、浏览器上下文、挑战重试与换路字段，以及与原生服务的注册顺序。
- **宿主**：逐项核对 `web`、两个 hosted provider 以及 `web-search-free` 的 ID、bundle、运行时替换规则和插件配置 schema。确认独立平台工具与 MCP 仍符合权限最小化原则。不能从“升级没覆盖配置文件”推导出“配置仍生效”。
- **补丁**：只在读懂差异后同步调整受审版本、函数、输入与输出指纹、完整迁移和还原测试。不要将未知文件的摘要直接填进已审核表，也不要通过放宽匹配来强打补丁。
- **策略**：同步审查 `config/zero-cost-policy.json`、`config/policy.mjs`、`config/package.json`、补丁器的准入逻辑、评分器与测试。只在审核之后运行以下命令；第一条会重新生成仓库内的受管 YAML，不会部署。

```powershell
npm run config:generate
if ($LASTEXITCODE -ne 0) { throw '生成失败' }
git diff -- config/
npm run config:check
if ($LASTEXITCODE -ne 0) { throw '模板检查失败' }
npm test
```

再用 `--upstream` 指向候选包根目录，不是其 `lib` 或父目录。没有新版本实包验证就保留旧版本，不声称已经支持。

## 回滚与停用

**回滚补丁和恢复 profile 是两件事。**

- 只撤销本版搜索代码：停用相关工具，保留禁用清单，确认已记录原件并且没有进程在写。运行 `node patches/apply-search-patches.mjs --profile "$profileDir" --revert --strict`。它使用配对的原件，不选择“最新备份”；**不会重新装回旧 Firecrawl 转发和旧计费顺序**。回到上游后失去代码层的四引擎限制，此时 `--check` 提示待应用是正常的。不要放开路由或直接恢复线上流量。
- 恢复整个 profile：回到预先验证的依赖、锁文件、上次可用配置与自有脚本组合。核对备份来源和差异，优先用干净副本验证。若历史版本有付费回退，维持工具关闭，先修正配置再启用。
- 可选 `--snapshot` 仅与 `--apply` 同用，记录的是**当时的配置**，不是迁移前全量备份。`<profile>/.dsh-search-patches/config-snapshots/` 可能含凭据。仅本机受限保存，禁止上传。`backups/` 中的代码备份亦不应随意执行。
- 停用时只处理本项目拥有的脚本、依赖和条目，不整目录删除共享的 `patches` 或 `mcp-servers`。尤其不要在删除搜索插件时同时移除宿主计费禁用项；先核对替代方案，无法确认就停用网页工具。

**交接记录**：附上实际版本、受改条目、离线命令与退出码、是否真的在宿主跑过、样本及失败项、回滚来源和未确认的费用/网络路径。不要附完整 profile 或日志。
