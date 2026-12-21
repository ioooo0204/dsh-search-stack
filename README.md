# DSH 搜索与抓取栈

Local Research 在 DeepSeek Harness 内接管 `web_search` 和 `web_fetch`。检索和抓取无需用户密钥，使用公开来源与本地模型。遇到拒绝访问、登录或验证码就停止，不把失败网址交给外部代理。

## 从这里开始

| 用途 | 入口 |
|---|---|
| 安装、使用、升级、回退 | [Local Research 指南](research/README.md) |
| 核对实际效果和局限 | [桌面验收记录](PROJECT-RECORD.md) |
| 比较检索质量 | [评分工具与样例](docs/benchmark/README.md) |
| 单独使用 arXiv MCP | [论文元数据工具](mcp/README.md) |

## 本地验证

在仓库根目录用 Node.js 22 或更高版本执行。无需安装 DSH、模型或提供账户信息。

```powershell
npm.cmd run verify
node docs/benchmark/compare.mjs --demo
```

第一条检查配置、文档链接和离线测试。第二条使用合成数据演示评分。两条命令均不会部署插件。桌面验证环境为 DSH 0.3.0-rc.2、Node.js 26 和 Python 3.14。

## 日常使用

- 查官方资料可用 `multi_search` 指定 `engines: ["docs"]`，仅查本地目录。打开原始链接仍需访问网站。
- 需要核对原文时用 `research_compare`，再用 `research_read` 按偏移回读。摘要、目录链接与正文分开标注。
- 查新闻时检查时间窗口和订阅覆盖。用 `research_status` 查看来源失败、冷却和本地处理状态。

公开搜索可能将关键词发送给站点。请勿提交密钥、私人资料或签名网址。项目的费用范围仅涵盖搜索、抓取和回退路径，未核查聊天模型或账户账单。

## 旧版兼容

仅维护仍使用 Union Search 的配置时才需要[旧版补丁器](patches/README.md)、[旧版验收](verify/README.md)和[历史排障](docs/PITFALLS.md)。Local Research 可独立安装、升级和恢复，无需重新安装旧插件或修改 DSH 本体。
