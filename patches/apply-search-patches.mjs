#!/usr/bin/env node
/**
 * DSH 搜索/抓取栈补丁器 —— 幂等，插件升级后自动重新应用。
 *
 * 为什么需要它：下面这些改动必须落在 node_modules 里（插件没有对外暴露配置项），
 * 而 `pnpm add` / `pnpm update` / DSH 插件页升级都会重装包目录，把改动冲掉。
 * 这个脚本在每次 install 之后自动跑一遍，按「内容特征」而不是「版本号」判断，
 * 所以升到新版本同样能重新打上。
 *
 * 用法：
 *   node ~/.dsh/patches/apply-search-patches.mjs          打补丁
 *   node ~/.dsh/patches/apply-search-patches.mjs --check  只检查，不改文件
 *   node ~/.dsh/patches/apply-search-patches.mjs --revert 从 .bak-* 备份还原
 *
 * 退出码：0 = 全部就位（或已跳过），1 = 有补丁打不上（锚点变了，需人工看）。
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const PROFILE = path.join(os.homedir(), ".dsh", "profiles", "desktop");
const NM = path.join(PROFILE, "node_modules");

const CHECK_ONLY = process.argv.includes("--check");
const REVERT = process.argv.includes("--revert");

/* ─────────────────────────── 补丁定义 ─────────────────────────── */

/**
 * 每个补丁描述一次「把 X 换成 Y」的替换，带一个唯一标记用于幂等判断。
 *
 * - `marker`：出现在文件里就说明补丁已经在位。
 * - `find` / `replace`：字面量替换（不用正则，避免转义地狱）。
 * - `optional: true`：包没装时跳过，不算失败。
 */
const PATCHES = [
  {
    id: "union-search-route-head",
    label: "union-search 路由优先级：把免费 keyless 引擎提到中文查询前面",
    file: path.join(NM, "dsh-union-search", "lib", "index.js"),
    optional: true,
    marker: '"firecrawl",\n\t\t"anysearch",\n\t\t"keenable",\n\t\t"bing",\n\t\t"so360"',
    find: `\tconst routeHead = /[\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]/.test(String(query ?? "")) ? [
\t\t"bing",
\t\t"baidu",
\t\t"so360",
\t\t"aliyun",
\t\t"anysearch"
\t] : [
\t\t"bing",
\t\t"exa",
\t\t"tavily"
\t];`,
    replace: `\tconst routeHead = /[\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]/.test(String(query ?? "")) ? [
\t\t"firecrawl",
\t\t"anysearch",
\t\t"keenable",
\t\t"bing",
\t\t"so360",
\t\t"baidu",
\t\t"aliyun"
\t] : [
\t\t"firecrawl",
\t\t"anysearch",
\t\t"keenable",
\t\t"exa",
\t\t"tavily",
\t\t"bing"
\t];`,
  },
  {
    id: "playwright-firecrawl-fallback",
    label: "playwright 抓取失败时回落到 Firecrawl 匿名档（过知乎等反爬站）",
    file: path.join(NM, "dsh-web-fetch-playwright", "lib", "index.js"),
    optional: true,
    marker: "firecrawlFallbackFetch",
    // 两段一起打：先插函数，再改 catch 块。任一段已在位就跳过那一段。
    steps: [
      {
        marker: "async function firecrawlFallbackFetch",
        find: "var PlaywrightFetchProvider = class {",
        replace: `/**
 * Firecrawl 匿名抓取兜底。
 *
 * playwright 渲染失败时（HTTP 403、Cloudflare 挑战未通过、站点拒绝自动化浏览器），
 * 走 Firecrawl 的 /v2/scrape 匿名档再试一次：它用自家集群渲染并返回已清洗的
 * Markdown，能过掉大部分针对无头浏览器的反爬。不需要任何 key。
 *
 * 返回 Markdown 文本；失败返回 null（由调用方继续抛原始错误）。
 */
async function firecrawlFallbackFetch(url, signal) {
\ttry {
\t\tconst controller = new AbortController();
\t\tconst timer = setTimeout(() => controller.abort(), 45e3);
\t\tconst onAbort = () => controller.abort();
\t\tsignal?.addEventListener("abort", onAbort, { once: true });
\t\tlet response;
\t\ttry {
\t\t\tresponse = await fetch("https://api.firecrawl.dev/v2/scrape", {
\t\t\t\tmethod: "POST",
\t\t\t\theaders: {
\t\t\t\t\t"content-type": "application/json",
\t\t\t\t\taccept: "application/json",
\t\t\t\t\t// 有 key 就带上，走付费档（1000 credits/月，10 次/分钟）；
\t\t\t\t\t// 没有则退回匿名档，受共享 IP 限流（HTTP 429）。
\t\t\t\t\t...process.env.FIRECRAWL_API_KEY ? { authorization: \`Bearer \${process.env.FIRECRAWL_API_KEY}\` } : {}
\t\t\t\t},
\t\t\t\tbody: JSON.stringify({
\t\t\t\t\turl,
\t\t\t\t\tformats: ["markdown"]
\t\t\t\t}),
\t\t\t\tsignal: controller.signal
\t\t\t});
\t\t} finally {
\t\t\tclearTimeout(timer);
\t\t\tsignal?.removeEventListener("abort", onAbort);
\t\t}
\t\tif (!response.ok) return null;
\t\tconst data = await response.json();
\t\tconst md = data?.data?.markdown;
\t\treturn typeof md === "string" ? md : null;
\t} catch {
\t\treturn null;
\t}
}
var PlaywrightFetchProvider = class {`,
      },
      {
        marker: "result?.statusCode >= 400",
        find: `\t\t\tdeadline.signal.addEventListener("abort", onAbort, { once: true });
\t\t\ttry {
\t\t\t\treturn await this.retrieve(session, url, config, deadline);
\t\t\t} finally {
\t\t\t\tdeadline.signal.removeEventListener("abort", onAbort);
\t\t\t}`,
        replace: `\t\t\tdeadline.signal.addEventListener("abort", onAbort, { once: true });
\t\t\ttry {
\t\t\t\tconst result = await this.retrieve(session, url, config, deadline);
\t\t\t\t/*
\t\t\t\t * 站点用 HTTP 4xx 直接拒绝自动化浏览器时，playwright 会把该状态码
\t\t\t\t * 当作正常结果返回（不抛异常），内容往往是反爬提示而不是正文。
\t\t\t\t * 这里按「状态码 >= 400」判定失败，交给 Firecrawl 匿名档重取。
\t\t\t\t */
\t\t\t\tif (result?.statusCode >= 400 && !(deadline.signal ?? signal)?.aborted) {
\t\t\t\t\tconst md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
\t\t\t\t\tif (md && md.trim().length >= 200) return capResult(url.toString(), 200, {
\t\t\t\t\t\tkind: "text",
\t\t\t\t\t\tcontent: md
\t\t\t\t\t});
\t\t\t\t}
\t\t\t\treturn result;
\t\t\t} finally {
\t\t\t\tdeadline.signal.removeEventListener("abort", onAbort);
\t\t\t}`,
      },
      {
        // marker 必须只匹配「第 3 段已经补进去」这一种形态。
        // 旧写法 "await firecrawlFallbackFetch(url" 会被第 2 段插入的代码命中
        // （那里也有 const md = await firecrawlFallbackFetch(url.toString(), ...)），
        // 于是第 3 段缺失时也报「已在位」，自动恢复静默失效。
        marker: "\t\t} catch (error) {\n\t\t\ttry {\n",
        find: `\t\t} catch (error) {
\t\t\tthrow translateError(error, deadline);
\t\t} finally {
\t\t\tawait closeSession(session);
\t\t\tif (acquired) this.semaphore.release();
\t\t}
\t}`,
        replace: `\t\t} catch (error) {
\t\t\ttry {
\t\t\t\tif ((deadline.signal ?? signal)?.aborted) throw error;
\t\t\t\tconst md = await firecrawlFallbackFetch(url.toString(), deadline.signal ?? signal);
\t\t\t\tif (md && md.trim().length >= 200) return capResult(url.toString(), 200, {
\t\t\t\t\tkind: "text",
\t\t\t\t\tcontent: md
\t\t\t\t});
\t\t\t} catch {}
\t\t\tthrow translateError(error, deadline);
\t\t} finally {
\t\t\tawait closeSession(session);
\t\t\tif (acquired) this.semaphore.release();
\t\t}
\t}`,
      },
    ],
  },
];

/* ─────────────────────────── 执行 ─────────────────────────── */

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

function backup(file) {
  const bak = `${file}.bak-autopatch-${stamp()}`;
  fs.copyFileSync(file, bak);
  return bak;
}

/** 还原：找同名 .bak-autopatch-* 里最新的那个覆盖回去。 */
function revertOne(file) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  if (!fs.existsSync(dir)) return `目录不存在，跳过`;
  const cands = fs
    .readdirSync(dir)
    .filter((n) => n.startsWith(`${base}.bak-autopatch-`))
    .sort();
  if (cands.length === 0) return `没有 .bak-autopatch-* 备份，跳过`;
  const latest = cands[cands.length - 1];
  fs.copyFileSync(path.join(dir, latest), file);
  return `已从 ${latest} 还原`;
}

/* ─────────────────────── 配置文件自动快照 ─────────────────────── */

/**
 * 插件会自己写 cordis.patch.yml（postinstall 插入行、运行时 pin provider 等），
 * 一旦写坏，用户既没察觉也没有回退点。这里在每次 install 时留一份快照。
 *
 * 只在内容真的变了才存，避免每次 install 都堆一份一模一样的文件。
 * 保留最近 KEEP 份，超出的从最旧的开始删。
 */
const PATCH_FILE = path.join(PROFILE, "cordis.patch.yml");
const SNAPSHOT_DIR = path.join(os.homedir(), ".dsh", "patches", "config-snapshots");
const KEEP = 10;

function snapshotConfig() {
  if (!fs.existsSync(PATCH_FILE)) return "配置文件不存在，跳过";

  const content = fs.readFileSync(PATCH_FILE, "utf8");
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });

  const snaps = fs
    .readdirSync(SNAPSHOT_DIR)
    .filter((n) => n.startsWith("cordis.patch.yml."))
    .sort();

  // 与最近一份内容相同就不重复存
  if (snaps.length > 0) {
    const newest = path.join(SNAPSHOT_DIR, snaps[snaps.length - 1]);
    try {
      if (fs.readFileSync(newest, "utf8") === content) {
        return `内容未变，沿用 ${snaps[snaps.length - 1]}`;
      }
    } catch {
      /* 读不了就当作需要新存一份 */
    }
  }

  const name = `cordis.patch.yml.${stamp()}`;
  fs.writeFileSync(path.join(SNAPSHOT_DIR, name), content, "utf8");

  // 超出上限就删最旧的
  const after = fs
    .readdirSync(SNAPSHOT_DIR)
    .filter((n) => n.startsWith("cordis.patch.yml."))
    .sort();
  const removed = [];
  while (after.length > KEEP) {
    const victim = after.shift();
    try {
      fs.unlinkSync(path.join(SNAPSHOT_DIR, victim));
      removed.push(victim);
    } catch {
      /* 删不掉就算了，下次再试 */
    }
  }

  return `已存 ${name}（共 ${after.length} 份${removed.length ? `，清理 ${removed.length} 份旧档` : ""}）`;
}

const snapshotNote = CHECK_ONLY ? "（--check 模式，不快照）" : snapshotConfig();

const results = [];

for (const patch of PATCHES) {
  const { id, label, file, optional } = patch;

  if (!fs.existsSync(file)) {
    results.push({ id, label, state: optional ? "skip" : "fail", detail: "文件不存在（插件未安装）" });
    continue;
  }

  if (REVERT) {
    const msg = revertOne(file);
    results.push({ id, label, state: "revert", detail: msg });
    continue;
  }

  let content;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (e) {
    results.push({ id, label, state: "fail", detail: `读取失败：${e.message}` });
    continue;
  }

  // 单步补丁
  if (!patch.steps) {
    if (content.includes(patch.marker)) {
      results.push({ id, label, state: "ok", detail: "已在位" });
      continue;
    }
    if (!content.includes(patch.find)) {
      results.push({ id, label, state: "fail", detail: "锚点未找到（插件版本结构可能变了，需人工核对）" });
      continue;
    }
    if (CHECK_ONLY) {
      results.push({ id, label, state: "todo", detail: "需要打补丁（--check 模式未改文件）" });
      continue;
    }
    const bak = backup(file);
    fs.writeFileSync(file, content.replace(patch.find, patch.replace), "utf8");
    results.push({ id, label, state: "applied", detail: `已打上（备份 ${path.basename(bak)}）` });
    continue;
  }

  // 多步补丁：逐段判断，全部已在位才算 ok
  let current = content;
  const done = [];
  const todo = [];
  let failed = null;

  for (const [i, step] of patch.steps.entries()) {
    if (current.includes(step.marker)) {
      done.push(i);
    } else if (!current.includes(step.find)) {
      failed = `第 ${i + 1} 段锚点未找到`;
      break;
    } else {
      todo.push(i);
    }
  }

  if (failed) {
    results.push({ id, label, state: "fail", detail: `${failed}（插件版本结构可能变了）` });
    continue;
  }
  if (todo.length === 0) {
    results.push({ id, label, state: "ok", detail: "已在位" });
    continue;
  }
  if (CHECK_ONLY) {
    results.push({ id, label, state: "todo", detail: `需要补 ${todo.length} 段（--check 未改文件）` });
    continue;
  }

  const bak = backup(file);
  for (const i of todo) {
    const step = patch.steps[i];
    current = current.replace(step.find, step.replace);
  }
  fs.writeFileSync(file, current, "utf8");
  results.push({
    id,
    label,
    state: "applied",
    detail: `已补 ${todo.length} 段（备份 ${path.basename(bak)}）`,
  });
}

/* ─────────────────────────── 输出 ─────────────────────────── */

const icon = { ok: "OK  ", applied: "PATCH", todo: "TODO", skip: "SKIP", fail: "FAIL", revert: "REV " };
// --check 是门禁：缺补丁（todo）同样算失败，否则脚本永远返回 0，无法用来判断。
const failed = results.filter((r) => r.state === "fail" || (CHECK_ONLY && r.state === "todo"));

console.log("");
console.log("═══ DSH 搜索/抓取栈补丁 ═══");
console.log(`  [CONF] cordis.patch.yml`);
console.log(`           ${snapshotNote}`);
for (const r of results) {
  console.log(`  [${icon[r.state] ?? r.state}] ${r.id}`);
  console.log(`           ${r.detail}`);
}
console.log("");

if (failed.length > 0) {
  const broken = failed.filter((r) => r.state === "fail").length;
  const pending = failed.length - broken;
  if (broken > 0) console.log(`注意：${broken} 个补丁打不上。插件可能改了内部结构，需要人工核对锚点。`);
  if (pending > 0) console.log(`注意：${pending} 个补丁还没打。运行 node ${import.meta.filename} 补上。`);
  console.log("补丁器位置：" + import.meta.filename);
  console.log("");
  process.exit(1);
}