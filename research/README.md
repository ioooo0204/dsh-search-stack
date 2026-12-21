# Local Research · 独立检索与正文读取

这是运行在 DSH 宿主内的本地插件，接管 `web_search` 和 `web_fetch`。本机验证的组合是 DSH 0.3.0-rc.2、Node 26、[依赖清单](package.json)。安装、检索、升级与版本回退均可独立于 Union Search 和 dsh-web-fetch-playwright 运行。原插件专有的引擎管理、视频搜索、浏览器搜索及高级抓取界面不属于新插件。

## 常用入口

日常使用直接调用 DSH 的 web_search 和 web_fetch。需要限定范围、核对引用或保存资料时，再用下表中的工具。升级后先看[验收汇总](../PROJECT-RECORD.md)和下文的磁盘、运行检查。

只需查找研究线索时，可用 `research_compare({query:"giant panda diet bamboo",abstracts:true,maxPages:2})`。公开主题词会发往 OpenAlex。此模式与 openAccess、指定网址互斥。返回的 evidenceType 为 indexed-abstract，正文仅按索引词位重建，空格与排版可能不同。用 research_read 传入引用里的 API 网址和偏移即可复核。引用时注明摘要及 record 中的书目链接，不能据此声称已阅读论文全文。常规检索不会自动启用该模式。

用 `node research/journey-check.mjs --abstracts "$HOME\.dsh\profiles\desktop" abstracts` 联网复测六个主题。用 `node research/journey-check.mjs --installed-abstracts "$HOME\.dsh\profiles\desktop" installed-abstracts` 加载安装模块，对另外三个主题独立下载复核。结果保存到 .research/journey-标签.json。

需要替代论文来源时可用 `research_compare({query:"coral bleaching temperature",openAccess:true})`。此选项把公开主题词发给 OpenAlex，不能同时指定 urls。仅选择标为开放且未标记撤稿的记录，优先读取 HTTPS PDF 链接，也可使用公开落地页。引用中的 discovery 和 record 标明检索渠道和书目记录。核对实际页面内容后再引用，不能将论文归于无法访问的指定机构。运行 `node research/journey-check.mjs --literature "$HOME\.dsh\profiles\desktop" oa` 可联网复测六个主题。

**新闻时效。** 用 multi_search 查询“国际气候新闻”、“今日のニュース”或“science news”。15 个 RSS 来源按需下载，在本地匹配主题。部分主题可匹配中英日同义词。普通英文新闻使用 npr、cbsworld。英文科技查询还可能将关键词提交给 Hacker News，指定 engines 为 ["arstech","npr"] 可仅查固定订阅。news 专指 Hacker News，submittedAt 表示投稿时间。纯新闻检索按时间倒序，默认过去七天，“最新”取过去 24 小时，“今天”和“本周”按本机日历从零点或周一零点算起。“昨天”、“昨日”和 yesterday 只取前一个本地日历日，before 为不含的上界。可设置 newsHours 为 1 至 720 的整数覆盖默认值。混合普通网页时只过滤新闻源。

**排查新闻空结果。** newsWindow.observed 列出 RSS 主题匹配前各订阅有效时间的最早值、最新值和条数，未保证区间内完整收录。excluded 统计主题匹配后被排除的条目，包括早于起点、缺少有效时间、未来时间和达到指定上界的记录。中文可指定 cnfinance、cndomestic、cnsports、cnsociety，日文可指定 yahoojp、itmedia，英文科学与技术可指定 sciencedaily、arstech。people 保留为手动来源，近期观测只读到了过期条目。

| 工具 | 用途 |
|---|---|
| `web_search` | 识别技术术语、语言、RFC 编号、论文或包名。明确的参考资料优先在本地查找。其余查询可能发往外部。 |
| `multi_search` | 参数 query、maxResults 和可选 engines。指定 `["docs"]` 可强制离线查目录。最多指定三个来源。noCache=true 跳过检索结果缓存的读写，仍遵守冷却和 RSS 本地缓存。seenIn 仅表示不同引擎收录。 |
| `platform_search` | 指定 platform 和 query，可选 github、npm、pypi、wikipedia、stackoverflow、hn、huggingface、crossref、arxiv、openalex、europepmc、crates、news、ithome、oschina、people、chinanews、cnworld、npr。PyPI 用精确包名。 |
| `research_compare` | query 可配 followUp，默认读 4 页，maxPages 上限 6。提供 urls 时只查这些地址。返回原文片段、偏移、时间、摘要哈希和失败原因。跨域词语重合不能证明来源独立或结论一致。 |
| `research_library` | 用户明确要求后用 remember 和 url 保存，forget 和 url 删除。find 和 query 只查本地。status 查看容量。最多 200 个无查询参数的公开地址、合计 7800 个片段，每篇最多 100000 个 UTF-16 代码单元。partial 标记未存完的页面。 |
| `web_fetch` | 读取直接可访问的公开 HTML、文本、PDF 或 Office 文档。默认返回前 24000 字符。 |
| `research_read` | 传入原 URL 和上段 nextOffset，按需设置 length，单段最多 100000 个 UTF-16 代码单元。incomplete 表示已到文档提取上限。 |
| `research_status` | 查看每个来源的成功、空结果、错误、冷却时间、缓存命中和目录规模。 |
| `arxiv_search`、`arxiv_fetch` | 使用本地 [arXiv 客户端](../mcp/arxiv-mcp.mjs) 获取论文元数据，无需另起 MCP 桥。 |

**路由和限制。** 支持中英日文字识别、关键词精简、有限的技术词双语映射。高分参考资料直接返回目录链接，不验证正文可用性。一般网页走 Mwmbl、必应中国直链和 360，技术查询使用本地目录、Mwmbl 和必应中国。site:域名 在返回时按主机边界过滤。中文新闻仅在新闻路由使用。专用查询可选 GitHub、npm、PyPI、Crossref、arXiv 或 Hugging Face。未启用第三方密钥、付费代理或托管模型回退。GitHub 组织/仓库、cargo add 包名、DOI、PMID 与 arXiv 编号优先走对应来源。失败时查看返回中的来源状态，不向其他服务重放被拒绝的页面。

**核对引用。** research_compare 每份文档最多扫描 200 万个 UTF-16 代码单元，最多同时读三个不同主机。两轮可以复用文档，rounds[].evidence 列出引用编号。用 research_read 按 url、offset 和片段长度重读，比较 digest 与 documentHash，再比较原文片段的 UTF-8 SHA-256 与 rawHash。partial 表示扫描或提取不完整。标有 similarTo 的近似转载不参与跨站共同词统计。运行 `node research/evidence-check.mjs --public "$HOME\.dsh\profiles\desktop"` 联网复测固定 RFC 样本，结果写入 .research/evidence.local.json。部署前可追加 --installed-baseline 对照当前安装版。

不要把口令、私有项目描述或含签名的 URL 当作公开搜索词。公开来源可能收到查询或改写后的关键词，需遵守站点条款。401、403、429 或被阻止的重定向会触发至少 15 分钟冷却。连续两次一般故障会暂时停用对应引擎，遵守更长的 Retry-After。成功缓存最多 64 项，常规有效 5 分钟，新闻结果缓存 1 分钟，订阅源内容缓存 5 分钟。查询键用 SHA-256，结果链接、标题和摘要仍可能包含敏感信息。状态落在 data/state.json，过期项在下次保存时清除。正文缓存只在进程内保留 3 分钟，最多六篇。切勿分享个人 profile 或备份。

**正文边界。** 限标准端口的 HTTP(S)，拒绝内网地址，连接固定到已检查的公网地址，只跟随同源重定向。读取上限 12 MB，HTML 上限 4 MB。普通 PDF 最多 400 页，提取约 200 万字符后停止。遇到内容稀少且需要脚本的公开页面，经确认后用 research_read 的 render=true。仅对 react.dev、vuejs.org、docs.docker.com 和 www.typescriptlang.org 的 HTTPS 页面启用，使用无登录态 Chromium，禁止第三方资源、表单和网络 API。复杂应用依然可能无法还原。不给拒绝访问的页面重试。

**本地处理。** 安装下方模型后，扫描 PDF 开头缺少文字时会尝试 OCR。混合 PDF 可指定 page 从 1 起每次读四页，tables=true 提取有框线的原生表格，ocr=true 强制识别，也适用于 PNG、JPEG、WebP。先保持相同参数用 nextOffset 读完窗口，再用 nextPage 翻页并重置 offset。扫描件数字和表格需对照原文。资料库以明文保存在 data/reading.sqlite，升级会复制到新版本，删除条目不会清理旧备份。更新和回退均复制当前资料库，旧备份不会因此重新生效。

**文档与溯源。** DOCX 提取段落，PPTX 按幻灯片文件编号读取，XLSX 按可见工作表读取单元格地址及已存值，不计算公式或加载外链。排版、图表和批注可能缺失。单个 XML 部件上限 8 MB，读取部件合计上限 24 MB，输出最多 100 万字符。网页支持 gzip、deflate、Brotli 和 HTML 字符集声明。research_read 的 fetchedAt 是抓取时间，digest 是当前提取窗口的 SHA-256。续读同一窗口时先比对 digest。research_compare 的 timedOut 表示总体超时，仍会返回已取得的摘录。research_status.reader 展示进程内下载次数、字节数、合并请求及冷却主机数，不输出查询内容。

## 查看开发题报告

**核对资料库摘录。** 新保存的页面有 documentHash 和 readAt。location 为 document 时，用 research_read 传原 URL、offset 和 length，并核对 digest 与 documentHash。两者不同表示网页提取结果已变化。location 为 stored 时，偏移仅针对旧版保存的文本。达到总片段或页面上限后返回 saved=false，既有内容保持不变。资料库不会自动淘汰历史页面。

**离线验证。** 使用安装环境的 Python 执行 `& $py -I -B -X utf8 research/library-check.py "$p\local-research\data"`，从安装目录读取模型，在临时目录验证长文、非 BMP 字符偏移、旧版写入和删除。执行 `& $py -I -B research/postings-check.py` 测量索引内存并核对 25 组词法排序。两者都不会修改个人资料库。

**排查空结果。** 通过 research_status 查看最近 100 次已完成检索的耗时和结果，排除缓存命中与合并的重复请求。ok 表示来源均正常且有结果，empty 表示全部返回空，filtered 表示过滤后无合格链接，partial 表示部分来源不可用，unavailable 表示本次所有来源不可用。partial 也可能没有结果。reader 和 fallbacks 是当前进程计数，分别显示下载及语义处理降级情况。运行面板在搜索保存时更新。

**目录复测。** 在仓库根目录运行 `node research/collection-check.mjs --offline .research/catalog.local.json`。换用 `--public` 并在末尾追加 profile 路径会获取每题首条原文，结果在 .research/collections.local.json。使用 `--changed` 可复用上一次观测，只检查 URL 改变的题目，跳过上次被拒绝或限流的题。后者仅适合调试，不用于验证时效性。

[扩充后复测](../docs/benchmark/research-expanded-20261216.json)和[早期观测](../docs/benchmark/research-20261216.json)只保存公开题编号、命中名次、耗时和来源状态。重建交互报告可运行以下命令。报告不联网，可按题目、语言、命中情况和路由筛选。完整条件见[项目记录](../PROJECT-RECORD.md)。观测没有包含账单或原始 URL，不能用于证明费用或重新标注。

```powershell
node research/report.mjs docs/benchmark/research-expanded-20261216.json report.local.html
```

## 验证与维护

### 从提问到原文引用

research_compare 在没有指定 urls 时会自动搜索。对于能识别的机构名称，部分查询会让必应优先查该站，其他引擎继续查公开网络。排序会参考标题、路径和摘要。命中同一站点的多个相关页面时依次读取，站点拒绝后可把余下名额用于其他来源。设置 diverse=true 或在问题中写“交叉验证”会优先选取不同主机。显式提供 urls 时不向搜索引擎提交问题。

在安装模型的机器上运行 `node research/journey-check.mjs --public "$p" sample`，可复测 12 个公开问题。每题最多读取三个候选页面。目标域名和两个核对词仅用于评分，引用需按偏移重读并通过文档指纹与原文校验。结果保存在 .research/journey-sample.json。可在标签后附加候选资产目录。公开网站可能限流，测量时间包括搜索与正文定位。命中只能说明找到候选段落，不能判断答案正确。

普通检索与 arXiv 元数据查询会在联网前拒绝疑似凭据。不要提交私人数据。正文请求遇到拒绝或服务器指定重试等待时间时，reader-cooldown.json 记录主机名的 SHA-256、HTTP 状态和到期时间，最多 128 项，不保存原始网址。哈希不能隐去容易猜到的域名。升级和回退保留这份状态，重启后仍遵守冷却时间。

### DSH 更新后

正常启动桌面版即可。插件加载时检查需要的宿主接口，每次启动约 9 秒后实际调用本地状态工具，并通过宿主用 RFC 9110 查本地目录，检查返回结构和目标地址。自检跳过检索结果缓存，可能计入本地查询统计。版本变化本身只提示，不自动下载、覆盖宿主或切换外部搜索源。

磁盘检查会报告宿主包版本。网页组件 dsh-web、dsh-tool-web、dsh-web-fetch-http 版本混装时，webPackageSet 检查会阻止切换。缺少必要接口、工具不能调用、托管搜索重新启用或抓取路由改变时，需要根据日志和运行验收失败项排查。若宿主根本没有加载插件，旧观测最多保留 15 分钟有效期，请核对报告的 at 晚于重启时间。磁盘检查通过不能替代运行验收。未来版本仍可能需要人工适配。

以下命令在仓库根目录运行。路径按实际安装调整。离线回归无须运行 DSH。新插件的运行与建库需要清单中的依赖，桌面迁移脚本复用已有版本。手动切换前关闭对应 profile。

```powershell
$p = "$HOME\.dsh\profiles\desktop"
$d = "D:\deepseek\resources\app\dsh"
npm.cmd run verify
npm.cmd run doctor -- --profile "$p" --runtime "$d"
node verify/profile.mjs --profile "$p"
node research/benchmark.mjs "$p\local-research\data\catalog.local.json"
node research/cli.mjs status --data "$p\local-research\data"
```

安装后打开 profile 中的 `local-research/data/dashboard.html`，查询后刷新查看本地快照。非空率和命中指定原文是两个指标。宿主启动约 9 秒后、此后每 5 分钟重新检查宿主版本、安装指纹、活跃插件、提供器和八个工具，失败写宿主警告。运行报告保存在 `data/runtime.local.json`，保留最近 30 个 UTC 日的采样数、失败数及首末采样时间。验收器拒绝超过 15 分钟的旧证据。停机期间没有采样，报告不能证明持续在线或账单情况。

首次建库访问 [catalog.mjs](catalog.mjs) 列出的官方目录，不递归访问子页。未成功的站点可能缺失。[SQLite 文档目录](https://www.sqlite.org/docs.html)不可用时补充人工核对的 18 个官方链接，linkOnly 表示仅有目录信息，无法保证本站正文可下载。下次建库仍会尝试更新该来源。离线测试只取目录前三项，按题库 URL 规则匹配，包含额外的八题。仓库不分发抓取的目录数据。

读取 HTML 时保留正文内的图片说明、SVG 标题和 MathML 替代文本。运行 `node research/html-check.mjs "$p"` 可用已安装依赖离线检查提取效果。网络请求只在 TCP 建连阶段尝试同一次解析得到且已验证的备用地址，每个地址族最多三个，连接和 TLS 握手合计上限 8 秒。运行面板按阶段显示下载失败次数。遇到 HTTP 拒绝不会改用其他地址重放。

```powershell
node research/catalog.mjs catalog.local.json "$p"
node research/benchmark.mjs catalog.local.json
node research/cli.mjs search "Python 异常处理" --profile "$p" --engines docs
```

[安装脚本](install.mjs) 支持全新 DSH profile 和旧 HTTP 基线迁移。全新安装先在配置目录用宿主的 pnpm 添加直接依赖，再从仓库根目录建库和安装。playwright-core 是渲染库，不是市场插件。已安装的机器无需重复安装。

```powershell
pnpm --dir "$p" add --save-exact cheerio@1.2.0 unpdf@2.2.3 playwright-core@1.65.2
node research/catalog.mjs catalog.local.json "$p"
node research/install.mjs --profile "$p" --runtime "$d"
node research/install.mjs --profile "$p" --runtime "$d" --apply
```

已有模型时，仅更新代码可执行 `node research/update.mjs --profile "$p" --runtime "$d"`，默认复用已安装的索引与模型。每次更新自动保留上一版。恢复 Local Research 版本时追加 `--restore research-release-时间戳`。两种操作默认预检，关闭桌面版后加 `--apply` 执行。回退保留当前资料库和统计，重新启动后才重新认证运行状态。原安装配置备份只适用于完全撤销安装，已卸载旧插件后不要恢复其配置。

**控制回退目录占用。** 默认资产、Python 路径、清单和代码都相同时，更新会跳过切换。运行 `node research/compact.mjs --profile "$p"` 预览旧版模型去重，追加 `--apply` 执行。仅用于可信的本机配置目录，需支持硬链接，操作时不要同时升级或回退。当前版和最新一份备份保持独立。只合并旧备份里通过固定哈希和安装指纹校验的五种模型文件，跳过不符合条件的版本和有外部链接的文件。代码、目录索引、个人资料库与检索状态不参与。旧备份共享模型内容，切勿就地改写。恢复时会复制成独立文件。bytes 表示减少的重复文件字节数，资源管理器按目录累计的逻辑大小可能没有变化。

**安装版专项检查。** 以下命令在仓库根目录执行。前两条使用安装资产和临时数据。第三条按固定公开样例访问 RFC Editor、中国新闻网和 OpenAlex。它观测独立 Node 进程中的 HTTP 和 Undici 请求，记录域名、HTTPS 与常见认证字段是否出现。结果保存在 .research/egress.local.json。

```powershell
$py = (Get-Content "$p/local-research/data/install.json" -Raw | ConvertFrom-Json).python
& $py -I -B -X utf8 research/worker-check.py "$p/local-research/data"
node research/render-check.mjs "$p"
node research/egress-check.mjs --public "$p"
```

```powershell
$py = (Get-Command python.exe).Source
& $py -I -m pip install -r research/requirements.txt
node research/models.mjs
node research/catalog.mjs .research/catalog.local.json "$p" --refresh
node research/benchmark.mjs .research/catalog.local.json
& $py -I -B research/vectors.py .research/catalog.local.json .research/models .research/vectors.npz
& $py -I -B -X utf8 research/worker-check.py .research
node research/update.mjs --profile "$p" --runtime "$d" --catalog .research/catalog.local.json --python "$py"
# 确认后给上一行加 --apply，切换后重启并重新验收。
```

本机测试使用 Python 3.14。初次迁移只安装基础目录功能，模型和向量在执行 update 后生效。下载的检索模型按文件大小与 SHA-256 校验。多语言 E5 用于目录召回和资料库，英文资料库查询还会融合 BGE 与 BM25，英文外部候选使用 MiniLM 重排。模型在本地按需加载，工作进程闲置两分钟后退出。模型不可用时基础目录仍可检索，OCR 与资料库需要本地工作进程。

下列命令只在主动复测时使用。前四条访问固定公开来源，live-check 和 coverage 会清空仓库 .research 中的搜索结果缓存并保留冷却状态。最后两条生成报告、比较指定文档。

```powershell
node research/page-check.mjs --public "$p"
node research/live-check.mjs --public "$p" "$py"
node research/coverage.mjs --public "$p" sample
node research/coverage.mjs --public "$p" semantic --holdout
node research/report.mjs .research/live.local.json report.local.html
node research/cli.mjs compare "asyncio" --url https://docs.python.org/3/library/asyncio.html --url https://docs.python.org/3/library/asyncio-task.html --profile "$p" --python "$py" --data .research
```

coverage 的 sample 用已安装目录运行 18 道来源题，不调用模型。--holdout 运行另 15 题，使用已安装的 Python 环境以及 .research 内相互匹配的候选目录、向量和模型。两者结果写入 .research/coverage，文件名取自标签。对照记录见[项目记录](../PROJECT-RECORD.md)。

已有完整目录时可在 catalog.mjs 命令末尾追加 `--topics=go,docker,wcag`，只补取指定主题的缺失入口。修改目录后必须同步重建向量。

以下命令依次复测安装目录的中日文定位、附加题首条正文和新闻时间。后两条联网，结果写入 .research。第一条使用工作区代码和已安装模型，不写桌面搜索历史。

```powershell
node research/language-check.mjs "$p" languages
node research/language-check.mjs "$p" extra "$p\local-research\data" --extra --public
node research/news-check.mjs --public "$p"
```

[独立配置示例](overlay.yml) 供纯 DSH base 和 web-app 的隔离 profile 使用。依赖须由宿主或 profile 提供，目录结构按照安装脚本准备。已有 Union 和 Playwright 的用户通过迁移脚本处理，避免重复条目。
