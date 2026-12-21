# 离线验收：比较原文命中，而不是数引擎

[回到仓库](../../README.md) · [20 题检索标注](search-cases.json) · [配对比较](compare.mjs) · [4 搜 + 2 抓烟测](cases.json) · [抓取和检索评分](score.mjs)

**两个工具都只读本地 JSON，不发搜索、抓取或模型请求。** 题集里的链接是评分标签，不是抓取授权。演示数据都标为 `synthetic`，不是 DSH 线上实测或账单证明。完整验收还需核对隔离 profile 的生效配置和实际网络路径，见[安装与验收](../../research/README.md)。

## 一分钟自检

在仓库根目录使用 Node.js 22 或以上版本：

```powershell
node docs/benchmark/compare.mjs --demo
node docs/benchmark/score.mjs docs/benchmark/example.json
node --test docs/benchmark/compare.test.mjs docs/benchmark/score.test.mjs
```

- 第一条用合成数据演示同题对照。20 个配对中，故意安排多引擎新增 7 道原文命中、丢掉 4 道，净增 3 道，即 15 个百分点。**这些数值不能用来推荐哪种搜索模式。**
- 第二条读取第一版[合成样例](example.json)：`hitAt3: 0.75`、`mrrAt3: 0.5`、`duplicateRate: 0.1667`、`completionRate: 0.5`、`p95: 5000` 毫秒。保留它是为了让旧的 6 行记录继续可读。
- 第三条覆盖规则、退出码和 CLI。两套记录不能混用：schema 2 专门用于 20 道搜索题的配对对照，schema 1 用于带 2 道抓取题的短烟测。

## 20 题配对：单引擎和多引擎分别找到了什么？

[题集](search-cases.json)固定 7 条中文、7 条英文、6 条日文真实技术查询。2026-12-13 逐条核对主标注指向项目或机构的官方资料，包括语言教程、平台文档、协议标准和论文 API 规则。第一版 4 道检索题也包含在内。它衡量的是**能否在前三条找到指定原文**，不是全网召回率、答案准确性或新闻时效性。

### 1. 生成两份空表

命令只向标准输出写模板，不会发送查询。模板含中文和日文；为避免 Windows PowerShell 5 的管道编码问题，用下列方式写 UTF-8。使用 `wx` 拒绝覆盖已有文件。两份本地记录均以被仓库忽略的 `.local.json` 结尾。

```powershell
node --input-type=module -e "import { template } from './docs/benchmark/compare.mjs'; import { writeFileSync } from 'node:fs'; writeFileSync('single.local.json', JSON.stringify(template('single', 'bing'), null, 2), { flag: 'wx' })"
node --input-type=module -e "import { template } from './docs/benchmark/compare.mjs'; import { writeFileSync } from 'node:fs'; writeFileSync('multi.local.json', JSON.stringify(template('multi'), null, 2), { flag: 'wx' })"
```

只预览、不落盘：`node docs/benchmark/compare.mjs --template single bing` 与 `node docs/benchmark/compare.mjs --template multi`。模板初始状态为所有题都跳过、`recordedSpendZero: false`，不能作为结果直接交付。

### 2. 控制变量并按实际结果填表

1. 只在确认授权、站点条款、robots 规则、网络去向和费用的前提下记录少量公开查询。优先复用有权使用的观察记录；不要自动批量调用、并发压测或主动制造线上错误。遇登录要求、拒绝、验证码、限流或费用不明就停止。不要为凑齐题数重发。
2. 在同一隔离环境固定 DSH 与插件版本、语言、时间段、网络、冷/热缓存和 `maxResults=3`。尽可能用同一个入口，例如 `multi_search` 的单个 `engines` 参数与包含该引擎的多个 `engines` 参数。前后轮换先后顺序，避免后运行的一组总是受缓存或限流影响。不要同时换题、入口、检索策略和网络。
3. `mode: single` 的每个已尝试条目必须**仅用**指定的 `engine`。示例选择 `bing`，因为默认中英日路由前三个候选都含它。多引擎组使用 `mode: multi, engine: null`，实际须至少尝试两家、包含基线、均在[允许清单](../../config/zero-cost-policy.json)。若改用其他单引擎，也要核对多组是否真的包括它。记录**实际尝试**的引擎，包括失败的；不能用宿主 provider 名、请求参数或只列成功引擎的返回值代替。无法核实填空列表，并把 `recordedSpendZero` 保持为 `false`。
4. 用下表格式录入 `rows`，不要更改 `id`、`query`、`mode`、`engine`、`suiteSha256`。每题恰好一行，顺序可变。未获许可的题在两份表均保留 `skipped`。若只有一侧已执行，**保留原记录、不把失败伪装成跳过**，改用新的、可比较的一对记录。对照器会拒绝两侧跳过项不同的结果。
5. 只保存脱敏的公开结果链接、状态、时间和渠道，不保存正文、私密查询、访问令牌、签名 URL、跟踪标识或完整日志。未能安全保存时，不把该轮用作正式比较。

### 3. 检查对照结果

```powershell
node docs/benchmark/compare.mjs single.local.json multi.local.json
if ($LASTEXITCODE -ne 0) { throw '先处理费用、记录或配对问题' }
```

对照器按当前固定题集计算 SHA-256，核对两边题集指纹、逐题原文、来源类型、引擎范围和缺测集合。指纹用于防止标签版本混淆，不证明输入真实。它**无法**检查操作者是否使用了相同环境、是否漏报调用、或是否真的没扣费。

- 先看 `kind`、`recordGate`、`coverage.paired/total` 及 `skipped`。无有效配对、渠道无法核验或自报非零支出时，不输出对照分数。部分覆盖不等于全量验收。
- `overall` 和 `byLanguage.zh/en/ja` 分别给出总分与分语言对照。内含 `single`、`multi` 两组及相互比较。只有 6–7 题的语言子集适合定位问题，不宜过度解读差异。
- `gained` 为仅多引擎命中的题号，`lost` 为仅单引擎命中的题号；`netHitAt3Delta` 是（新增减丢失）除以该组固定题数。结果说明这批查询的**模式差异**，不能证明是哪家引擎的独立贡献，也不代表多个转载可以交叉证实。
- `emptyRate` 为成功但无结果数 / 已尝试数，`failureRate` 为非成功数 / 已尝试数。返回了非目标链接的题是未命中，不算空结果。失败或部分失败另看 `outcomes` 与原始脱敏记录。
- `medianPairedDeltaMs` 为逐题“多引擎用时减单引擎用时”的最近秩中位数，正值表示多引擎更慢；它不是两组 p50 直接相减。含失败，跳过不计。`attemptedEngineSlots` 是每题去重后的尝试渠道数总和，不含同渠道重试次数，不代表账单或真实请求数。

## 两种记录的共用字段

| 字段 | 记录规则 |
|---|---|
| `kind` | 观察记录填 `observed`，合成数据填 `synthetic`，不能混用。不要把演示数据改标签冒充实测。 |
| `recordedSpendZero` | 布尔值。复核该轮供应商、用量与设置后才填 `true`；费用不明或产生费用填 `false`。评分器不读账单。 |
| `outcome` | `ok`、`error`、`timeout`、`denied`、`rate-limited`、`skipped`。按整次工具调用记录，部分引擎失败不自动算全题失败。拒绝访问或挑战不能记作成功，429 记限流并停止。 |
| `ms` | 从发起到终止的非负整数毫秒，失败也记；跳过填 `null`。 |
| `providers` | 实际尝试过的引擎 ID，含失败项、去重。跳过必须填 `[]`。搜索只能来自准入清单；schema 1 的抓取只能是单个 `http` 或获准的本地 `playwright`。 |
| 搜索 `urls` | 依原排名记录 0–3 个不含凭据的公开 HTTP(S) 结果链接，勿挑选或先去重。`ok` 可为空；其他状态必须为空。 |

### schema 1：保留原抓取验收

继续使用 [cases.json](cases.json) 中的四个原查询及两个抓取检查点任务。以 [example.json](example.json) 为结构参考，删除所有演示值，另存 `smoke.local.json`，每题恰好一行。两个抓取行不填 `urls`，改填 `status`（HTTP 状态整数，未获响应则为 `null`）和 `complete`（布尔）。只有 2xx、正文非错误/挑战页、无截断、两处检查点都存在才可填 `true`；判断由记录者完成。跳过项为 `status: null, complete: false`。执行 `node docs/benchmark/score.mjs smoke.local.json`，看 `attempted/total`、`costPolicy` 与 `fetch.completionRate`，后者是两次抓取中完整成功的比例。

## 统一口径

- 退出码 **2**：输入格式、字段或配对有误；**1**：渠道/费用未核实或全部跳过；**0**：记录通过适用的自报约束，**不是质量达标**。合成数据也能通过检查。
- `hitAt3`：前三条命中任一认可原文的题数 / 固定检索题数。`mrrAt3`：每题取首个命中排名的倒数，未命中计 0，再除以固定题数。两者都不从分母移除失败和跳过。主标注只认精确链接，合法镜像、版本页或新路径可能漏记，需人工复核并对两组同步重算。
- `duplicateRate`：题内重复链接总数 / 所有结果链接数，无结果为 `null`。仅在离线比较时忽略片段、常见追踪参数和尾斜杠，排序查询参数，统一百分号编码大小写；其他参数保留。与插件自身去重算法不同，不得用它改写真实访问地址。
- `p50/p95`：已尝试调用的最近秩百分位（向上取整），包含失败，不计跳过，无观察值时为 `null`。先排除成本或权限不明的方案，再比较原文命中、抓取完整度、首条排名、重复和延迟。分数相近时，优先选网络请求和数据接收方较少的方案。
