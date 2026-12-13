import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setImmediate as tick } from "node:timers/promises";
import { test } from "node:test";
import { createArxivClient } from "./arxiv-mcp.mjs";

const entry = fileURLToPath(new URL("./arxiv-mcp.mjs", import.meta.url));
const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const init = request(0, "initialize", {
  protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" },
});
const metadata = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};
const search = (id, args) => request(id, "tools/call", { name: "arxiv_search", arguments: args });
const callSearch = (call, query = "attention", args = {}) => call("arxiv_search", { query, ...args });
const callFetch = (call, id) => call("arxiv_fetch", { id });

function stdio(lines, mock = 'async () => { throw Error("offline"); }') {
  // 通过真正的单文件入口运行。预加载仅用于测试，子进程不会访问互联网。
  const preload = "data:text/javascript," + encodeURIComponent("globalThis.fetch = " + mock + ";");
  const input = lines.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join("\r\n");
  const result = spawnSync(process.execPath, ["--import", preload, entry], {
    encoding: "utf8", input, timeout: 6000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").filter(Boolean).map((s) => JSON.parse(s));
}

function feed(id = "1706.03762v2", summary = "Abstract text.") {
  return '<?xml version="1.0"?><atom:feed xmlns:atom="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">' +
    '<!-- <entry>not a real entry</entry> --><atom:entry xml:lang="en">' +
    '<atom:id>http://arxiv.org/abs/' + id + '</atom:id>' +
    '<atom:title>A &amp; B &#x1F680; &#128640; &amp;lt; <![CDATA[<X> & Y]]></atom:title>' +
    '<atom:published>2017-06-12T00:00:00Z</atom:published><atom:updated>2017-06-13T00:00:00Z</atom:updated>' +
    '<atom:summary>' + summary + '</atom:summary>' +
    ["一", "B", "C", "D", "E"].map((a) => "<atom:author><atom:name>" + a + "</atom:name></atom:author>").join("") +
    '<atom:category term="cs.LG"/><atom:category term="cond-mat.mes-hall"/>' +
    "<arxiv:primary_category scheme='https://arxiv.org' term = 'cond-mat.mes-hall'/>" +
    '<atom:link href="https://example.invalid/wrong" title="pdf"/></atom:entry></atom:feed>';
}

// 可控的时钟、无外网；限流测试不需要真实等待。
function fake(handler = () => new Response(feed()), timeoutMs = 30000) {
  const requests = [];
  let time = 0;
  const call = createArxivClient({
    now: () => time,
    wallNow: () => Date.UTC(2026, 11, 6, 8, 49, 0) + time,
    delay: async (ms) => { time += ms; },
    fetchImpl: async (url, opts) => {
      requests.push({ url: new URL(url), opts, time });
      return handler(requests.length, opts);
    },
    timeoutMs,
  });
  return { call, requests, advance: (ms) => { time += ms; } };
}

test("stdio: legacy negotiation, notifications, unknown tools and errors", () => {
  const replies = stdio([
    init, request(undefined, "notifications/initialized"), request(undefined, "no/reply"),
    search(undefined, { query: "ignored" }), request(1, "tools/list"),
    request(2, "missing"), request(3, "tools/call", { name: "unknown", arguments: {} }),
    search(4, { query: " " }), request("ping", "ping"),
  ]);
  assert.equal(replies.length, 6);
  const byId = new Map(replies.map(({ id, ...r }) => [id, r]));
  assert.equal(byId.get(0).result.protocolVersion, "2024-11-05");
  assert.deepEqual(byId.get(1).result.tools.map((t) => t.name), ["arxiv_search", "arxiv_fetch"]);
  assert.equal(byId.get(2).error.code, -32601);
  assert.equal(byId.get(3).error.code, -32602);
  assert.equal(byId.get(4).result.isError, true);
  assert.deepEqual(byId.get("ping").result, {});
});

test("stdio: modern discovery, per-request version validation and resultType", () => {
  const result = stdio([
    request(1, "server/discover", { _meta: metadata }),
    request(2, "tools/list", { _meta: metadata }),
    request(3, "tools/list", { _meta: { ...metadata, "io.modelcontextprotocol/protocolVersion": "unknown" } }),
    request(4, "server/discover"),
    request(5, "initialize", { protocolVersion: "unsupported" }),
  ]);
  assert.ok(result[0].result.supportedVersions.includes("2026-07-28"));
  assert.equal(result[1].result.resultType, "complete");
  assert.equal(result[2].error.code, -32022);
  assert.equal(result[2].error.data.requested, "unknown");
  assert.equal(result[3].error.code, -32602);
  assert.equal(result[4].result.protocolVersion, "2025-11-25");
});

test("stdio: malformed, null and oversized input recover through the final unterminated line", () => {
  const result = stdio(["{", "null", "[]", request(null, "ping"), "你".repeat(23000), request(9, "ping")]);
  assert.deepEqual(result.map((r) => r.error?.code), [-32700, -32600, -32600, -32600, -32600, undefined]);
  assert.match(result[4].error.message, /64 KiB/);
  assert.equal(result[5].id, 9);
});

test("stdio: tool call and cancellation do not suppress a coalesced peer", () => {
  const result = stdio([
    init, search(1, { query: "A" }), search(2, { query: "A" }),
    request(undefined, "notifications/cancelled", { requestId: 1 }), request(3, "ping"),
  ], "async () => new Response(" + JSON.stringify(feed()) + ")");
  assert.deepEqual(result.map((r) => r.id).sort(), [0, 2, 3]);
  assert.match(result.find((r) => r.id === 2).result.content[0].text, /1706\.03762v2/);
});

test("search: field, category, pagination, HTTPS, entities, canonical links and bounded preview", async () => {
  const { call, requests } = fake(() => new Response(feed(undefined, "😀".repeat(602))));
  const text = await callSearch(call, "Ada Lovelace", {
    field: "au", category: "cs.LG", start: 5, maxResults: 2, sortBy: "lastUpdatedDate",
  });
  assert.equal(requests.length, 1);
  const { url, opts } = requests[0];
  assert.equal(url.origin + url.pathname, "https://export.arxiv.org/api/query");
  assert.equal(opts.redirect, "error");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    search_query: 'cat:cs.LG AND (au:"Ada Lovelace")', start: "5", max_results: "2",
    sortBy: "lastUpdatedDate", sortOrder: "descending",
  });
  assert.match(text, /^Untrusted arXiv data/);
  assert.match(text, /A & B 🚀 🚀 &lt; <X> & Y/);
  assert.match(text, /cond-mat\.mes-hall/);
  assert.match(text, /一, B, C, D et al\. \(5 total\)/);
  assert.doesNotMatch(text, /example\.invalid/);
  assert.ok(text.endsWith("😀".repeat(600) + "…"));
});

test("fetch: preserve a PDF link's explicit version, complete metadata and abstract; normalize legacy IDs", async () => {
  const summary = "完整".repeat(630);
  const { call, requests } = fake((n) => new Response(feed(n === 1 ? "1706.03762v2" : "hep-th/9901001v1", summary)));
  const result = await callFetch(call, "https://arxiv.org/pdf/1706.03762v2.pdf?download=1#page=2");
  assert.equal(requests[0].url.searchParams.get("id_list"), "1706.03762v2");
  assert.ok(result.endsWith(summary));
  assert.match(result, /Authors: 一, B, C, D, E/);
  assert.match(result, /PDF: https:\/\/arxiv\.org\/pdf\/1706\.03762v2/);
  await callFetch(call, "arXiv:hep-th/9901001");
  assert.equal(requests[1].url.searchParams.get("id_list"), "hep-th/9901001");
  await assert.rejects(callFetch(fake().call, "1706.03762v1"), /different paper or version/);
});

test("invalid arguments are rejected locally rather than silently coerced", async () => {
  const { call, requests } = fake();
  for (const id of ["", "not-an-id", "https://example.invalid/abs/1706.03762", "1706.03762,1706.03763", "1713.03699", "1706.03762v0"]) {
    await assert.rejects(callFetch(call, id));
  }
  for (const args of [{ query: " " }, { query: "\ud800" }, { query: "x".repeat(513) }, { maxResults: 1.1 }, { maxResults: "2" },
    { maxResults: 0 }, { maxResults: 51 }, { category: "cs.LG OR all:other" }, { start: -1 }, { start: 29999 },
    { field: "wrong" }, { sortBy: "wrong" }, { extra: true }]) {
    await assert.rejects(callSearch(call, "x", args));
  }
  assert.equal(requests.length, 0);
});

test("non-Atom, malformed, truncated or error feeds never masquerade as zero results", async () => {
  for (const xml of ["<html>oops</html>", "<feed><entry>", "<feed></other>", "<feed><entry/></feed>",
    "<!DOCTYPE feed><feed/>", feed().replace("&#128640;", "&#x110000;"),
    "<feed><entry><id>http://arxiv.org/api/errors#bad</id><title>Error</title></entry></feed>"]) {
    await assert.rejects(callSearch(fake(() => new Response(xml)).call), /Atom|rejected/);
  }
  await assert.rejects(callSearch(fake(() => new Response("<feed/>", { headers: { "content-type": "text/html" } })).call), /Atom/);
  const { call } = fake(() => new Response("<feed></feed>"));
  assert.equal(await callSearch(call), "No papers found.");
  await assert.rejects(callFetch(call, "1706.03762"), /No paper/);
});

test("response size guard checks both Content-Length and actual streamed bytes", async () => {
  const tooBig = 2 * 1024 * 1024 + 1;
  await assert.rejects(callSearch(fake(() => new Response("<feed/>", { headers: { "Content-Length": String(tooBig) } })).call), /oversized/i);
  await assert.rejects(callSearch(fake(() => new Response(new Uint8Array(tooBig))).call), /oversized/i);
});

test("identical calls share in-flight work, then a 10-minute cache; distinct queries run serially", async () => {
  let running = false;
  const { call, requests, advance } = fake(async () => {
    assert.equal(running, false);
    running = true;
    await tick();
    running = false;
    return new Response(feed());
  });
  await Promise.all([callSearch(call), callSearch(call), callSearch(call, "B"), callSearch(call, "C")]);
  assert.deepEqual(requests.map((r) => r.time), [0, 3000, 6000]);
  await callSearch(call);
  assert.equal(requests.length, 3);
  advance(600000);
  await callSearch(call);
  assert.equal(requests.length, 4);
});

test("429 respects Retry-After, suppresses queued requests, and never caches errors", async () => {
  const { call, requests, advance } = fake((n) =>
    n === 1 ? new Response("", { status: 429, headers: { "Retry-After": "21" } }) : new Response(feed()));
  await Promise.all([
    assert.rejects(callSearch(call), /429.*21s/),
    assert.rejects(callSearch(call, "B"), /cooling down/),
  ]);
  advance(20000);
  await assert.rejects(callSearch(call), /cooling down/);
  assert.equal(requests.length, 1);
  advance(1000);
  await callSearch(call);
  assert.equal(requests.length, 2);
});

test("deadline aborts a stalled HTTP request", async () => {
  const { call } = fake((_, { signal }) => new Promise((resolve, reject) => {
    const safety = setTimeout(() => resolve(new Response("<feed/>")), 500);
    signal.addEventListener("abort", () => { clearTimeout(safety); reject(signal.reason); }, { once: true });
  }), 10);
  await assert.rejects(callSearch(call), /timed out/);
});

test("stdio: a malformed UTF-8 query cannot silently turn into a different search", () => {
  const malformed = Buffer.from(JSON.stringify(search(1, { query: "BROKEN" })));
  malformed[malformed.indexOf("BROKEN")] = 255;
  const input = Buffer.concat([Buffer.from(JSON.stringify(init) + "\n"), malformed,
    Buffer.from("\n" + JSON.stringify(request(2, "ping")) + "\n")]);
  const noNetwork = "data:text/javascript," + encodeURIComponent("globalThis.fetch = () => process.exit(7);");
  const result = spawnSync(process.execPath, ["--import", noNetwork, entry], {
    input, encoding: "utf8", timeout: 6000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(replies[1].error.code, -32700);
  assert.equal(replies[2].id, 2);
});

test("503 Retry-After accepts HTTP dates in UTC, invalid dates use the full safe delay", async () => {
  const dates = ["Sun, 06 Dec 2026 08:49:37 GMT", "Sunday, 06-Dec-26 08:49:37 GMT", "Sun Dec  6 08:49:37 2026"];
  for (const header of [...dates, null, "-1", "1.5", "Wed, 31 Feb 2027 12:00:00 GMT", "???"]) {
    const seconds = dates.includes(header) ? 37 : 60;
    const { call, requests, advance } = fake(n => n === 1
      ? new Response("", { status: 503, headers: header === null ? {} : { "Retry-After": header } })
      : new Response(feed()));
    await assert.rejects(callSearch(call), new RegExp(`503.*${seconds}s`));
    advance(seconds * 1000 - 1);
    await assert.rejects(callSearch(call, "other"), /cooling down/);
    assert.equal(requests.length, 1);
    advance(1);
    await callSearch(call);
    assert.equal(requests.length, 2);
  }
});

test("a cancelled subscriber settles independently while its shared request stays in flight", async () => {
  const gate = Promise.withResolvers();
  const { call, requests } = fake(() => gate.promise);
  const controller = new AbortController();
  const cancelled = call("arxiv_search", { query: "attention" }, controller.signal);
  const survivor = callSearch(call);
  await tick();
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort();
  try {
    assert.equal(await Promise.race([rejection.then(() => true), tick(false)]), true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].opts.signal.aborted, false);
  } finally {
    gate.resolve(new Response(feed()));
  }
  assert.match(await survivor, /1706\.03762v2/);
});

test("a late HTTP result is not cached, even if the transport ignored the deadline", async () => {
  const { call, requests, advance } = fake(n => {
    if (n === 1) advance(30001);
    return new Response(feed());
  });
  await assert.rejects(callSearch(call), /timed out/);
  await callSearch(call);
  assert.equal(requests.length, 2);
});

test("pending queue has a hard limit and cancelled work never contacts the API", async () => {
  const { call, requests } = fake();
  const controller = new AbortController();
  const discarded = call("arxiv_search", { query: "discard" }, controller.signal);
  const waiting = Array.from({ length: 7 }, (_, i) => callSearch(call, "q" + i));
  controller.abort();
  await Promise.all([
    assert.rejects(discarded, { name: "AbortError" }),
    assert.rejects(callSearch(call, "overflow"), /queue is full/),
    ...waiting,
  ]);
  assert.equal(requests.length, 7);
  assert.ok(requests.every((r) => r.url.searchParams.get("search_query") !== "all:discard"));
});

test("cache eviction bounds retained results and supports legacy subject-class aliases", async () => {
  const { call, requests } = fake(() => new Response(feed("math/0309136v2")));
  await callFetch(call, "math.GT/0309136v2");
  for (let i = 0; i < 32; i++) await callSearch(call, "q" + i);
  await callFetch(call, "math.GT/0309136v2");
  assert.equal(requests.length, 34);
});

test("unexpected output size, malformed UTF-8 and split multibyte characters", async () => {
  await assert.rejects(callFetch(fake(() => new Response(feed(undefined, "x".repeat(270000)))).call, "1706.03762"), /too large/);
  await assert.rejects(callSearch(fake(() => new Response(new Uint8Array([0xff]))).call), /Could not read/);
  const xml = Buffer.from(feed(undefined, "摘要"));
  const split = xml.indexOf("摘要") + 1;
  const { call } = fake(() => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(xml.subarray(0, split));
      controller.enqueue(xml.subarray(split));
      controller.close();
    },
  })));
  assert.match(await callSearch(call), /摘要/);
});
