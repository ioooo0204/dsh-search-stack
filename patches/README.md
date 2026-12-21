# 搜索补丁器与旧版迁移

[补丁器](apply-search-patches.mjs)是独立的 Node.js 22+ 脚本，**不安装依赖、不执行插件、不访问网络，默认只检查当前目录**。请先读[零费用配置](../config/cordis-snippet.yml)和[旧版升级指南](https://github.com/ioooo0204/dsh-search-stack/blob/d22308a3564ee18cf7ee48994ced759416fd4350/docs/UPGRADE.md)。不要把补丁加入 `postinstall`：在人工校验完成前不要启动该 profile。

## 在隔离 profile 上运行

在本仓库根目录执行。把占位路径换成已核对的 **profile 根目录**，不是 `node_modules`、仓库或用户主目录。先停止该 profile 的 DSH 与包管理器，保留原配置、锁文件和自有改动。

```powershell
$profileDir = 'C:\path\to\isolated-profile'
node patches/apply-search-patches.mjs --profile "$profileDir" --check --strict
```

| 输出 | 意义 |
|---|---|
| `OK` | 搜索门禁在位且已核对可回退的配对原件，或可选 Playwright 已是官方原版。回滚模式下也可能表示已是原版。 |
| `SKIP` | 未安装的选装包。非严格模式下两个包都可跳过，不能据此宣称已部署。 |
| `TODO` | 确认是可处理的旧版或待应用文件；**只检查时没有写入**。 |
| `FAIL` | 未知文件、版本不符、缺失、写锁或 I/O 错误。先处理失败，不能用强制覆盖解决。 |
| `APPLIED` / `REVERT` | 已写入并复读比对，或已从配对备份恢复。 |

- 退出码 `0` 表示操作成功（含允许的跳过），`1` 表示仍有 `TODO` 或发生错误，`2` 表示参数不合法。`--strict` 要求安装搜索插件；Playwright 未安装仍可跳过，安装了却不完整则失败。
- `--json` 只输出一条 JSON，包含 `ok`、`action`、`results`（每项含 `id`、`state`、`detail` 等）。参数无效时返回 `ok: false` 与 `error`。机器读取应同时看退出码和逐项状态，不能把任意退出码 1 当作可直接应用。
- `--check`、`--apply`、`--revert` 互斥。写操作必须显式指定 `--profile`。路径按当前工作目录解析，不使用环境变量猜测目标。

确认只有可迁移项且没有 `FAIL` 后，再运行：

```powershell
node patches/apply-search-patches.mjs --profile "$profileDir" --apply --strict
if ($LASTEXITCODE -ne 0) { throw '应用失败，请检查输出和备份' }
node patches/apply-search-patches.mjs --profile "$profileDir" --check --strict
if ($LASTEXITCODE -ne 0) { throw '门禁未通过，请勿启用' }
```

## 实际修改了什么

| 包与入口 | 已核对的处理范围 |
|---|---|
| `dsh-union-search` 的 `0.41.81`（兼容旧版 `0.41.2` 和 `0.41.3`） 装载入口 `lib/index.js` | 修改 `effectiveDisabledEngines` 和 `routeEngines`。允许集合固定为 Bing、360、DuckDuckGo、Mwmbl，再减去用户禁用项。旧版只调路由头，未限制后续候选。 |
| `dsh-web-fetch-playwright@0.2.23/lib/index.js` | **选装迁移**。官方原件不写入。仅当整文件匹配本库 `e5fd8c4` 三段补丁时移除旧转发逻辑，结果必须与官方原版指纹一致。 |

0.41.81 专用补丁优先使用宿主 configure 接口，减少失败重放，按跨引擎出现次数和引擎内排名合并结果。含汉字且不含日文假名时默认 `so360 → mwmbl → bing → ddg`，其他输入默认 `mwmbl → bing → so360 → ddg`。自定义 `fallbackOrder` 只能把允许项提到前面，既不能解禁，也不能重新引入其他计费候选。有时间限制时按上游 `TIME_ENGINES` 稳定前置支持项。上游 `multi_search` 的默认并发仍取路由前三项，不承诺每次都成功或覆盖全部四家。显式引擎列表和单引擎调用由上游对有效禁用集的检查约束。

旧抓取补丁会把失败 URL 交给第三方、可能读取付费凭据，还可能把原站的错误状态改写为成功。新版不再安装这种逻辑。默认使用原生 HTTP；若需要合法动态页面的本地渲染，参考[可选配置](../config/playwright-opt-in.yml)。尊重站点的访问限制，保留错误状态和用户取消语义。

**范围限制：** 补丁器只校验这两个插件入口，不验证 DSH 主程序、动态配置、平台工具、其他插件或 MCP，也不能保证服务端将来的收费规则。应同时保留[策略生成的禁用清单](../config/zero-cost-policy.json)，防止包被重新安装后丢失代码保护。每次安装、更新或替换插件后，重新运行配置审计和 `--check --strict`。

## 备份、回退和故障处理

- 写入前检查所有已安装目标的包名、版本、ESM 入口及**整文件 SHA-256**。除 `main` 外，还会检查存在的 [Node.js `exports` 根入口](https://nodejs.org/api/packages.html#package-entry-points)，防止审计文件与实际加载的模块不一致。计算指纹时仅归一化 UTF-8 BOM 和 CRLF；常规 LF、CRLF 与 BOM 会在写回时保留。残缺旧补丁、其他手改、未知同版本重打包都拒写。脚本不接受命令行覆盖指纹。
- 支持包目录链到同一 `node_modules` 内的 pnpm 虚拟存储。外部链接、链接形式的入口文件、链接形式的状态目录都会被拒绝。脚本在入口旁写临时文件再重命名替换，不会原地改写 pnpm 的共享硬链接。
- `<profile>/.dsh-search-patches/backups/` 下的 `*.stock.bak` 按补丁后文件摘要配对，`*.legacy.bak` 仅供旧版存档。不会按时间猜备份。已有补丁时，`--check` 和重复 `--apply` 也会验证配对原件；备份缺失或损坏不会误报就绪。此时请保留现场，用精确锁定的原包和新隔离 profile 重建，不要把当前插件改名伪装成原件。
- 任一目标预检失败时不写入插件。正常执行中某一步写入失败，会尝试撤回并复读本次已替换的入口。**不是断电时仍可保证原子的多文件事务**。若被强制中断或回滚未完成，脚本会保留 `<profile>/.dsh-search-patches/write.lock` 阻止下次运行。锁中记录进程号、操作和开始时间，**不能仅凭时间自动清锁**。先停用插件，确认没有写进程，核对各入口与备份是否完整，再处理残留锁并重新检查。
- 默认不触碰 `cordis.patch.yml`。只有 `--apply --snapshot` 才把配置额外复制到 `<profile>/.dsh-search-patches/config-snapshots/`。快照是**可能含凭据的明文**，与上一份相同则不重复保存，只保留最近十份本工具命名的快照。源码备份及快照只放在受限的本机目录，不要分享、提交或上传。Windows 请核对目录 ACL。

仅在明确需要去掉搜索代码保护、且仍保留禁用清单时回退：

```powershell
node patches/apply-search-patches.mjs --profile "$profileDir" --revert --strict
```

`--revert` 恢复的是已验证的搜索插件**官方原版**，不是旧的混合计费路由。不会重新启用第三方抓取，也不会恢复 YAML、MCP 或包版本。配对备份缺失或已损坏时拒绝写入。回退成功后，再次 `--check --strict` 报搜索 `TODO` 是预期行为。

## 维护者验证

```powershell
node --test patches/apply-search-patches.test.mjs
```

离线套件通过子进程验证真实 CLI 的只读默认值、参数与拒写行为；用缩小夹具测试成功路径、路由、硬链接、快照和异常回滚，不需要安装 DSH 或访问个人 profile。升级版本时，先在隔离副本中审查上游源码与策略，验证原件、旧版迁移和补丁后指纹，执行 `node --check` 以及应用、复检、重复应用、回退全流程。不要只替换哈希来让未知版本通过。
