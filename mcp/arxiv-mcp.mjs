#!/usr/bin/env node
/**
 * arXiv MCP server — 零依赖，纯 Node 实现。
 *
 * 为什么自己写：npm 上的 arxiv-mcp-server 依赖 Python 3.11/3.12 + Poetry，
 * 本机只有 3.14，装不上。arXiv 的 API 本身就是公开的 Atom XML，直接请求即可，
 * 不需要任何 SDK。
 *
 * 提供两个工具：
 *   arxiv_search  — 按关键词/作者/分类检索论文
 *   arxiv_fetch   — 按 arXiv id 取摘要与元数据
 *
 * 协议：MCP stdio，换行分隔的 JSON-RPC 2.0。
 */

const ARXIV_API = "http://export.arxiv.org/api/query";
const UA = "dsh-arxiv-mcp/1.0 (+https://github.com/dsh)";

/** 极简 XML 取值：取第一个 <tag>...</tag> 的文本内容。 */
function pick(xml, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeXml(m[1].trim()) : "";
}

/** 取所有同名标签的内容数组。 */
function pickAll(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g");
  let m;
  while ((m = re.exec(xml)) !== null) out.push(decodeXml(m[1].trim()));
  return out;
}

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析 Atom feed 里的每个 <entry>。 */
function parseEntries(xml) {
  const entries = [];
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const body = m[1];
    const idUrl = pick(body, "id");
    const id = idUrl.replace(/^https?:\/\/arxiv\.org\/abs\//, "").replace(/v\d+$/, "");
    const links = pickAll(body, "link");
    const pdfLink = (() => {
      const pm = /<link[^>]*title="pdf"[^>]*href="([^"]+)"/.exec(body);
      return pm ? pm[1] : "";
    })();
    entries.push({
      id,
      title: pick(body, "title"),
      summary: pick(body, "summary"),
      published: pick(body, "published"),
      updated: pick(body, "updated"),
      authors: pickAll(body, "name"),
      categories: (() => {
        const cats = [];
        const cre = /<category[^>]*term="([^"]+)"/g;
        let cm;
        while ((cm = cre.exec(body)) !== null) cats.push(cm[1]);
        return cats;
      })(),
      absUrl: idUrl,
      pdfUrl: pdfLink || (id ? `https://arxiv.org/pdf/${id}` : ""),
      primaryCategory: (() => {
        const pm = /<arxiv:primary_category[^>]*term="([^"]+)"/.exec(body);
        return pm ? pm[1] : "";
      })(),
    });
  }
  return entries;
}

async function arxivSearch({ query, maxResults = 10, sortBy = "relevance", category = "" }) {
  if (!query || !String(query).trim()) throw new Error("query is required");
  const parts = [];
  if (category) parts.push(`cat:${category}`);
  parts.push(`all:${String(query).trim()}`);
  const params = new URLSearchParams({
    search_query: parts.join(" AND "),
    start: "0",
    max_results: String(Math.min(Math.max(Number(maxResults) || 10, 1), 50)),
    sortBy: sortBy === "submittedDate" ? "submittedDate" : "relevance",
    sortOrder: "descending",
  });
  const res = await fetch(`${ARXIV_API}?${params}`, {
    headers: { "user-agent": UA, accept: "application/atom+xml" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`arXiv API HTTP ${res.status}`);
  const xml = await res.text();
  return parseEntries(xml);
}

async function arxivFetch({ id }) {
  if (!id || !String(id).trim()) throw new Error("id is required");
  const clean = String(id).trim().replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//, "").replace(/\.pdf$/, "").replace(/v\d+$/, "");
  const params = new URLSearchParams({ id_list: clean, max_results: "1" });
  const res = await fetch(`${ARXIV_API}?${params}`, {
    headers: { "user-agent": UA, accept: "application/atom+xml" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`arXiv API HTTP ${res.status}`);
  const entries = parseEntries(await res.text());
  if (entries.length === 0) throw new Error(`no paper found for id ${clean}`);
  return entries[0];
}

const TOOLS = [
  {
    name: "arxiv_search",
    description:
      "Search arXiv for academic papers. Returns title, authors, abstract, categories, arXiv id and PDF link. Use this instead of web search when the question is about research papers, methods, or academic literature.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords, title words, or author name." },
        maxResults: { type: "number", description: "How many papers to return (1-50, default 10)." },
        sortBy: {
          type: "string",
          enum: ["relevance", "submittedDate"],
          description: "relevance (default) or submittedDate for newest first.",
        },
        category: {
          type: "string",
          description: "Optional arXiv category filter, e.g. cs.LG, cs.CL, stat.ML, cs.CV.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "arxiv_fetch",
    description: "Fetch one arXiv paper's full metadata and abstract by its arXiv id (e.g. 1706.03762).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "arXiv id, with or without version suffix." } },
      required: ["id"],
    },
  },
];

/** 把结果压成给模型读的紧凑文本。 */
function formatSearch(entries) {
  if (entries.length === 0) return "No papers found.";
  return entries
    .map((e, i) => {
      const authors = e.authors.slice(0, 4).join(", ") + (e.authors.length > 4 ? ` et al. (${e.authors.length} total)` : "");
      return [
        `${i + 1}. ${e.title}`,
        `   arXiv: ${e.id}  |  ${e.published.slice(0, 10)}  |  ${e.primaryCategory || e.categories[0] || "?"}`,
        `   Authors: ${authors}`,
        `   PDF: ${e.pdfUrl}`,
        `   Abstract: ${e.summary.slice(0, 600)}${e.summary.length > 600 ? "…" : ""}`,
      ].join("\n");
    })
    .join("\n\n");
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) void handle(line);
  }
});

async function handle(line) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  const { id, method, params } = req;
  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "arxiv-mcp", version: "1.0.0" },
        },
      });
    }
    if (method === "notifications/initialized") return;
    if (method === "tools/list") {
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    }
    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments ?? {};
      let text;
      if (name === "arxiv_search") {
        text = formatSearch(await arxivSearch(args));
      } else if (name === "arxiv_fetch") {
        text = formatSearch([await arxivFetch(args)]);
      } else {
        throw new Error(`unknown tool: ${name}`);
      }
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }] },
      });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (error) {
    return send({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `Error: ${error?.message ?? error}` }], isError: true },
    });
  }
}

process.stderr.write("arxiv-mcp server running on stdio\n");
