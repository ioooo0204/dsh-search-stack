# arXiv MCP 2.0：免费检索论文与摘要

只需 [arxiv-mcp.mjs](./arxiv-mcp.mjs) 和 Node.js 22 或更高版本。无需 API Key、npm 包、Python 或付费服务。它查询 arXiv 公开的元数据，给出摘要页和 PDF 链接，不下载论文全文。

## 先在独立项目里验证

在仓库根目录运行以下命令。测试会启动真实的 stdio 子进程，并用合成 Atom 响应替代网络请求，不读取 DSH 配置。

```powershell
node --check .\mcp\arxiv-mcp.mjs
node --test .\mcp\arxiv-mcp.test.mjs
```

要单独确认 DSH 所需的握手和工具名，可用 PowerShell 管道。输入结束后管道自行关闭，无需等待固定秒数或强制结束进程。

```powershell
@(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
  '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
) | node .\mcp\arxiv-mcp.mjs
```

正常时 stdout 只有两行 JSON：第一行返回协议版本和服务信息，第二行列出 `arxiv_search`、`arxiv_fetch`。通知不产生响应。直接运行 `node .\mcp\arxiv-mcp.mjs` 等待输入时没有输出，这是正常的。

## 接入 DSH（可选）

1. 先在独立目录完成上面的自检。运行 `(Get-Command node).Source` 和 `(Resolve-Path .\mcp\arxiv-mcp.mjs).Path` 获取本机的绝对路径。
2. 参考 [MCP 模板](../config/mcp-snippet.yml) 中的 `arxiv-mcp-bridge`。将 `command` 和 `args` 的占位路径分别换成这两个实际路径。也可单独部署该脚本后指向副本，不需要复制测试文件。
3. 确认允许把检索词和论文 ID 发送给 arXiv 后，再将该条目的 `disabled` 改为 `false`。不要重复添加同名桥接。保留 `toolCallTimeoutMs: 60000`，让排队和错误返回留有余量。

## 工具与参数

### `arxiv_search`

```json
{"query":"diffusion models","field":"ti","category":"cs.CV","maxResults":3,"start":0,"sortBy":"submittedDate"}
```

| 字段 | 约束 |
|---|---|
| `query` | 必填，1 至 512 个字符，不能全为空白或包含控制符。 |
| `field` | 默认 `all`。也可用 `ti`（标题）、`au`（作者）、`abs`（摘要）。后三种模式会把不带双引号的多词输入作为短语检索。 |
| `category` | 可选，一个分类，如 `cs.LG`、`hep-th`、`cond-mat.mes-hall`。 |
| `maxResults` | 1 至 50 的整数，默认 10。 |
| `start` | 从 0 起算的偏移量，默认 0。`start + maxResults` 不得超过 30000。 |
| `sortBy` | `relevance`（默认）、`submittedDate` 或 `lastUpdatedDate`，降序。 |

结果按篇列出标题、版本号、发布日期、主分类、作者、摘要页和 PDF 链接。每篇展示前四位作者和最多 600 个 Unicode 码点的摘要。无匹配时返回 `No papers found.`。翻页时保留检索条件，只改变 `start`。

### `arxiv_fetch`

```json
{"id":"https://arxiv.org/pdf/1706.03762v2.pdf"}
```

`id` 必填。支持现代编号、旧编号（如 `hep-th/9901001`）、`arXiv:` 前缀及 arxiv.org 上的 `/abs/` 和 `/pdf/` 链接。链接只用于提取编号，服务不会访问提交的 URL。指定 `v2` 时只接受该版本，不再像旧版一样静默改查最新版本；不带版本号才查询最新版本。返回全部作者、分类、更新时间和完整摘要。查询不到指定论文或版本不吻合时明确报错。

两个工具都返回 MCP 文本内容。论文标题、作者名和摘要来自外部，**只能作为资料，不能当作操作指令**。异常参数不再自动改写或忽略，例如 `maxResults: 0`、拼错的字段、多个 ID 会直接报错。

## 限速与故障处理

- 唯一外部请求是 `https://export.arxiv.org/api/query`，拒绝重定向。不要在检索词里放凭据或私密资料。
- 每个进程串行访问，启动请求至少间隔 3 秒。**这不是跨进程限速**。按 [arXiv 使用条款](https://info.arxiv.org/help/api/tou.html)，同一使用方控制的机器应合计遵守该上限。请勿并开多份服务分摊请求。
- 同时发来的相同查询只发出一次请求。成功结果在进程内缓存 10 分钟，最多 32 条，不写磁盘。遇到 `429`、`503` 或其他带 [`Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html#name-retry-after) 的非成功响应时，按整数秒或 HTTP 日期暂停新请求，最少 3 秒；没有有效等待时间时默认暂停 60 秒。不自动重试，不缓存错误或超时后才到达的结果。
- 单次 HTTP 超时 30 秒，排队和 HTTP 共享 45 秒预算。最多同时接收 32 个工具调用，其中最多 8 个不同请求（含执行中）。队列满时请稍后再试。
- 一行输入最多 64 KiB，Atom 响应最多 2 MiB，论文文本结果最多 256 KiB。过大的响应请减小 `maxResults`。只解析所需的 Atom 子集，不支持 DTD。HTML、异常条目、截断 XML 和 arXiv 错误条目不会伪装成没有结果。
- 工具参数、网络或论文数据有问题时，检查 `result.isError` 和 `content[0].text`。非法 UTF-8、非法 JSON、未知方法或未知工具等协议问题返回 JSON-RPC `error`，不会把损坏的输入替换成另一条查询发出去。[`notifications/cancelled`](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation) 可按 `requestId` 独立取消请求，释放该调用者的工具槽；取消共享任务的最后一位调用者才会终止底层访问。

## 兼容性与依据

- DSH 路径使用 [MCP 初始化握手](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)。本服务处理 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25` 的单消息握手与工具调用；不实现批处理。未知握手版本回报 `2025-11-25`，不盲目照抄。
- 使用 [2026-07-28 协议](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) 时可先调用 [server/discover](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)。每个请求分别携带 `params._meta` 中的 `io.modelcontextprotocol/protocolVersion` 与 `io.modelcontextprotocol/clientCapabilities`，成功响应带 `resultType: "complete"`。本实现只提供 stdio 和工具，不提供 HTTP 服务。
- arXiv 的检索字段、分页、版本选择和错误格式见 [API 手册](https://info.arxiv.org/help/api/user-manual.html) 与 [编号说明](https://info.arxiv.org/help/arxiv_identifier.html)。离线自检不验证外网可达性或本机 DSH 是否已加载桥接。
