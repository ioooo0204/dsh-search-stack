#!/usr/bin/env node
/**
 * DSH desktop / Node 22+ / 单文件、无依赖、默认只读。
 * 只接受已核对的 npm 发布文件、旧版三段补丁和本版精确输出。
 * 不执行插件、不读取 API 密钥、不发网络请求。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SEARCH = "dsh-union-search";
const BROWSER = "dsh-web-fetch-playwright";
const STATE = ".dsh-search-patches";
const sha = data => createHash("sha256").update(data).digest("hex");
const lf = text => text.replaceAll("\r\n", "\n");

// 对整个 lib/index.js (UTF-8、去首个 BOM、LF) 校验，不依赖行号/宽泛的 marker。
// legacy 对应本库 e5fd8c4 版补丁的完整输出；旧版缺段或私改均不猜测修复。
const REVIEWED = {
  [SEARCH]: [{
    version: "0.41.2",
    stock: "91a1cb3c13341e4b8b86dfd9d3a0643f0a2308d77d75e73a50cecdae79874ca4",
    legacy: "75a3e5aca9f426eef779311689427e7be8d7c72516ba4505689653bbe3a82924",
    patched: "b6f3d54d99b281fd864c77a01c324cbf137449fd856a0ec0c49237d0df8dcbed",
  }, {
    version: "0.41.3",
    stock: "c86bb4fb56059c2832252cda05808905dc71a2b3f424f96cf6cb794cdd20a136",
    legacy: "24c914db7189cc133c1a53d13a828742d498ce5715dcbd3cc8b1e3cd6ff15380",
    patched: "76b1a0e6b4117b99a2b262a15f4fe9aae60f49b0fc6eef77fa345453e063b021",
  }, {
    version: "0.41.81",
    stock: "f32ae36410a41a8517d5408a5f65b478a6c7ead0ba301d9afcb4a732e52e4501",
    legacy: "744e2e2dba8a0421890a86444906da0705f401ea47c0cee896884db818df8351",
    patched: "6c880dc3c9d8d0ef341774d77ec3a9761938c4e0f28e3651b6c0bc781cc718b3",
  }],
  [BROWSER]: {
    version: "0.2.23",
    stock: "c7aa338a392ae2512ab765cfab500754dc755fbdebc3f2b410a44950480713ce",
    legacy: "cb62bb74be40fa9f229d32d2449abbbe39d144296a28822c1ce5bdfc7c220fb3",
  },
};

// 这些函数仅作为源码注入已验明的模块；ALL_ENGINES 等由该模块提供。
// 保持源文本稳定。修改时应对 npm 原始产物重新审查并更新输出指纹。
function effectiveDisabledEngines(cfg) {
  const allowed = new Set(["bing", "so360", "ddg", "mwmbl"]);
  const disabled = new Set(normalizeDisabledEngines(cfg?.disabledEngines));
  return ALL_ENGINES.filter(engine => !allowed.has(engine) || disabled.has(engine));
}

function routeEngines(query, { timeRange, disabledEngines = [], fallbackOrder = [] } = {}) {
  const disabled = new Set(effectiveDisabledEngines({ disabledEngines }));
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const defaults = cjk.test(String(query ?? ""))
    ? ["bing", "so360", "ddg", "mwmbl"]
    : ["ddg", "bing", "mwmbl", "so360"];
  const custom = Array.isArray(fallbackOrder) ? fallbackOrder : [];
  const ordered = [...new Set([...custom, ...defaults])]
    .filter(engine => defaults.includes(engine) && ALL_ENGINES.includes(engine) && !disabled.has(engine));
  if (!timeRange) return ordered;
  return [
    ...ordered.filter(engine => TIME_ENGINES.includes(engine)),
    ...ordered.filter(engine => !TIME_ENGINES.includes(engine)),
  ];
}

function requireState(ok, detail) {
  if (!ok) throw new Error(detail);
}

function uniqueIndex(text, token) {
  const start = text.indexOf(token);
  requireState(start !== -1 && start === text.lastIndexOf(token), "锚点缺失或不唯一，未写入");
  return start;
}

function replaceRange(text, from, until, value) {
  const start = uniqueIndex(text, from);
  const end = text.indexOf(until, start + from.length);
  requireState(end > start, "结束锚点缺失，未写入");
  return text.slice(0, start) + value + text.slice(end);
}

// 0.41.81: 宿主可同时暴露旧 register 与新 configure。避免旧注册重复解析冻结的字典。
// 多搜失败直接报告，禁止转单搜重放。HTML/原始响应读取遇拒绝时也不重试。
function desktopRoute(query, { timeRange, disabledEngines = [], fallbackOrder = [] } = {}) {
  const disabled = new Set(effectiveDisabledEngines({ disabledEngines }));
  const chinese = /\p{Script=Han}/u.test(query) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(query);
  const defaults = chinese ? ["so360", "mwmbl", "bing", "ddg"] : ["mwmbl", "bing", "so360", "ddg"];
  const custom = Array.isArray(fallbackOrder) ? fallbackOrder : [];
  const ordered = [...new Set([...custom, ...defaults])]
    .filter(engine => defaults.includes(engine) && ALL_ENGINES.includes(engine) && !disabled.has(engine));
  if (timeRange) ordered.sort((a, b) => Number(TIME_ENGINES.includes(b)) - Number(TIME_ENGINES.includes(a)));
  return ordered;
}

function adaptDesktop(text) {
  // Equal coverage: interleave per-engine ranks after the upstream cross-source count.
  const loop = "for (const { engine, sources } of rawResults) for (const source of sources) {";
  const order = "order: itemSeq++";
  uniqueIndex(text, loop);
  uniqueIndex(text, order);
  text = text.replace(loop, "for (const { engine, sources } of rawResults) for (const [rank, source] of sources.entries()) {")
    .replace(order, "order: rank * (limit * rawResults.length + 1) + itemSeq++");
  const legacy = 'else if (typeof svc.register === "function") try {';
  uniqueIndex(text, legacy);
  text = text.replace(legacy, 'else if (typeof svc.configure !== "function" && typeof svc.register === "function") try {');
  text = replaceRange(text, "async function fetchRawWithRetry(", "const SNIPPET_MAX_BY_ENGINE =", [
    "async function fetchRawWithRetry(url, signal, acceptLang, egress, extraHeaders) {",
    "  return (await fetchRaw(url, signal, acceptLang, egress, extraHeaders)).html;",
    "}",
    "const fetchHtmlWithRetry = fetchHtml;",
    ""
  ].join("\n"));
  text = replaceRange(text, "\t\t\t\t\tmultiFailure = error instanceof", "\n\t\t\t\t}", "\t\t\t\t\tthrow error;");
  text = replaceRange(text, "\t\t\tif (result.sources && result.sources.length === 0) {\n\t\t\t\tawait new Promise", "\n\t\t\treturn {", "");
  return replaceRange(text, '\t\t\t\t\tif (failure.class === "transient" && !failure.rateLimited', "\n\t\t\t\t\tif (!fallbackOnSet.has", "");
}

export function upgradeSearch(text, version) {
  if (version === "0.41.81") text = adaptDesktop(text);
  for (const fn of [effectiveDisabledEngines, routeEngines]) {
    const start = uniqueIndex(text, `function ${fn.name}(`);
    const end = text.indexOf("\n}", start);
    requireState(end > start, `找不到 ${fn.name} 的函数体结尾`);
    const body = version === "0.41.81" && fn === routeEngines
      ? desktopRoute.toString().replace("function desktopRoute(", "function routeEngines(")
      : fn.toString();
    text = text.slice(0, start) + lf(body) + text.slice(end + 2);
  }
  return text;
}

// v1 升级时还原出干净的搜索基线供 --revert 使用。必须再次通过 stock 完整指纹。
function nativeSearch(text) {
  return replaceRange(text, "\tconst routeHead = ", "\n\tconst head = ", [
    '\tconst routeHead = /[\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]/.test(String(query ?? "")) ? [',
    '\t\t"bing",', '\t\t"baidu",', '\t\t"so360",', '\t\t"aliyun",', '\t\t"anysearch"',
    '\t] : [', '\t\t"bing",', '\t\t"exa",', '\t\t"tavily"', '\t];',
  ].join("\n"));
}

// 只移除旧版的第三方 URL 转发与错误改写，不往 Playwright 添加任何网络逻辑。
export function nativePlaywright(text) {
  text = replaceRange(text, "/**\n * Firecrawl 匿名抓取兜底。", "var PlaywrightFetchProvider = class {", "");
  const start = '\t\t\tdeadline.signal.addEventListener("abort", onAbort, { once: true });';
  return replaceRange(text, start, "\n\t/**", [
    start,
    "\t\t\ttry {",
    "\t\t\t\treturn await this.retrieve(session, url, config, deadline);",
    "\t\t\t} finally {",
    '\t\t\t\tdeadline.signal.removeEventListener("abort", onAbort);',
    "\t\t\t}",
    "\t\t} catch (error) {",
    "\t\t\tthrow translateError(error, deadline);",
    "\t\t} finally {",
    "\t\t\tawait closeSession(session);",
    "\t\t\tif (acquired) this.semaphore.release();",
    "\t\t}",
    "\t}",
  ].join("\n"));
}

function parseSource(bytes) {
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = lf(raw.slice(bom.length));
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  return { text, encode: value => Buffer.from(bom + value.replaceAll("\n", eol)) };
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function within(root, target) {
  const rel = path.relative(root, target);
  requireState(rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel),
    "路径超出预期目录，拒绝处理");
  return target;
}

function checkedFile(root, file) {
  requireState(stat(file)?.isFile(), `缺少常规文件或文件是链接：${path.basename(file)}`);
  return within(root, fs.realpathSync.native(file));
}

function packageFiles(profile, name, versions) {
  const accepted = Array.isArray(versions) ? versions : [versions];
  const modules = path.join(profile, "node_modules");
  if (!stat(modules)) return null;
  requireState(stat(modules).isDirectory(), "node_modules 必须是 profile 内的普通目录");
  const pkg = path.join(modules, name);
  if (!stat(pkg)) return null;
  // pnpm 的包入口可以是指向 node_modules/.pnpm 的内部链接，但不能跳出本 profile。
  const dir = within(modules, fs.realpathSync.native(pkg));
  const metadata = JSON.parse(fs.readFileSync(checkedFile(dir, path.join(dir, "package.json")), "utf8"));
  requireState(metadata.name === name && accepted.includes(metadata.version) && metadata.type === "module"
    && ["lib/index.js", "./lib/index.js"].includes(metadata.main),
    `包名、入口或版本不符；本版仅审查 ${name}@${accepted.join(" / ")} ESM`);
  // Node 会优先解析 exports。只检查 main 可能补到没有实际加载的文件。
  if (metadata.exports !== undefined) {
    const entry = metadata.exports?.["."];
    const typed = name === BROWSER && entry?.default === "./lib/index.js"
      && entry.types === "./lib/types/index.d.ts"
      && Object.keys(entry).every(key => ["types", "default"].includes(key));
    requireState(entry === "./lib/index.js" || typed, "包的 exports 入口未审查，停止处理");
  }
  return { file: checkedFile(dir, path.join(dir, "lib", "index.js")), version: metadata.version };
}

function verifiedSource(text, hash) {
  requireState(sha(text) === hash, "整文件 SHA-256 不符，拒绝写入；请核对版本、旧补丁完整性及本地修改");
  return text;
}

function backupPath(state, name, after) {
  return path.join(state, "backups", `${name}-${sha(after)}.stock.bak`);
}

function plan(profile, state, name, entries, options) {
  const variants = Array.isArray(entries) ? entries : [entries];
  const versions = variants.map(entry => entry.version);
  const installed = packageFiles(profile, name, versions);
  if (!installed) {
    requireState(!(options.strict && name === SEARCH), "未安装必需的 dsh-union-search");
    return { version: versions[0], state: "skip", detail: "未安装，可选" };
  }
  const { file, version } = installed;
  const review = variants.find(entry => entry.version === version);
  const before = fs.readFileSync(file);
  const { text, encode } = parseSource(before);
  const digest = sha(text);
  const search = name === SEARCH;
  const revert = options.action === "revert";
  const legacy = digest === review.legacy;
  const native = digest === review.stock;
  const patched = search && digest === review.patched;
  const base = { file, before, version };
  requireState(native || patched || legacy, "整文件 SHA-256 未识别；可能存在版本漂移、缺段或本地修改");
  if (!search && native) return { ...base, state: "ok", detail: "原生 Playwright，无旧版第三方转发" };
  if (patched) {
    // “可回退”也是就绪条件。即使只是检查，也要验证配对备份，不能只看补丁指纹。
    const backup = checkedFile(state, backupPath(state, name, before));
    const after = fs.readFileSync(backup);
    const source = parseSource(after);
    verifiedSource(source.text, review.stock);
    requireState(source.encode(upgradeSearch(source.text, version)).equals(before), "备份与当前文件不配对");
    if (!revert) return { ...base, state: "ok", detail: "四引擎门禁及语言路由在位，已核对回滚原件" };
    return { ...base, after, state: "todo", detail: "还原已核验的搜索插件原版，仍须保留禁用清单" };
  }
  if (revert) {
    requireState(!legacy, "检测到旧版，先用 --apply 迁移；不恢复旧版第三方兜底");
    return { ...base, state: "ok", detail: "已是官方原版" };
  }
  if (!search) {
    const after = encode(verifiedSource(nativePlaywright(text), review.stock));
    return { ...base, after, legacy, state: "todo", detail: "退役旧版第三方转发，恢复原生 Playwright" };
  }
  const stock = legacy ? encode(verifiedSource(nativeSearch(text), review.stock)) : before;
  const after = encode(verifiedSource(upgradeSearch(text, version), review.patched));
  return { ...base, stock, after, legacy, state: "todo", detail: "安装四引擎门禁及语言路由" };
}

function ensureDirectory(dir) {
  if (!stat(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  requireState(stat(dir).isDirectory(), `状态目录不是普通目录：${path.basename(dir)}`);
}

function writeNew(file, bytes, mode = 0o600) {
  const fd = fs.openSync(file, "wx", mode);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    fs.unlinkSync(file);
    throw error;
  }
}

function storeOnce(file, bytes) {
  if (!stat(file)) writeNew(file, bytes);
  requireState(stat(file).isFile() && fs.readFileSync(file).equals(bytes), "备份内容异常，拒绝覆盖");
}

function snapshot(profile, state) {
  const config = checkedFile(profile, path.join(profile, "cordis.patch.yml"));
  const bytes = fs.readFileSync(config);
  const dir = path.join(state, "config-snapshots");
  ensureDirectory(dir);
  const snaps = fs.readdirSync(dir).filter(name =>
    /^cordis\.patch\.yml\.\d{13}-[0-9a-f-]{36}$/.test(name) && stat(path.join(dir, name)).isFile()
  ).sort();
  if (snaps.length && fs.readFileSync(path.join(dir, snaps.at(-1))).equals(bytes)) return "内容未变";
  // 同毫秒连续快照仍能按文件名识别最新的一份。
  const lastStamp = Number(snaps.at(-1)?.split(".").at(-1).slice(0, 13) ?? 0);
  const stamp = Math.max(Date.now(), lastStamp + 1);
  requireState(stamp < 1e13, "快照目录中存在异常时间戳");
  const name = `cordis.patch.yml.${stamp}-${randomUUID()}`;
  writeNew(path.join(dir, name), bytes);
  for (const old of snaps.slice(0, Math.max(0, snaps.length - 9))) fs.unlinkSync(path.join(dir, old));
  return `已保存 ${name}（明文，仅本机保存）`;
}

// 同目录写临时文件后 rename；绝不原地改写可能由 pnpm 硬链接的文件。
function replaceFile(file, expected, next) {
  const temp = path.join(path.dirname(file), `.dsh-${randomUUID()}.tmp`);
  const original = stat(file);
  requireState(original?.isFile(), "插件入口已变更，请重试");
  writeNew(temp, next, original.mode & 0o777);
  try {
    requireState(stat(file)?.isFile() && fs.readFileSync(file).equals(expected), "插件文件在检查后已改变");
    fs.renameSync(temp, file);
  } catch (error) {
    if (stat(temp)?.isFile()) fs.unlinkSync(temp);
    throw error;
  }
}

function commit(profile, state, plans, options, report) {
  const changes = plans.filter(p => p.after);
  if (!changes.length && !options.snapshot) return;
  ensureDirectory(state);
  const lock = path.join(state, "write.lock");
  const fd = fs.openSync(lock, "wx", 0o600);
  const written = [];
  let keepLock = false;
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, action: options.action, started: new Date().toISOString() }));
    fs.fsyncSync(fd);
    if (changes.length && options.action === "apply") {
      const backups = path.join(state, "backups");
      ensureDirectory(backups);
      for (const p of changes) {
        if (p.legacy) storeOnce(path.join(backups, `${p.pkg}-${sha(p.before)}.legacy.bak`), p.before);
        if (p.stock) storeOnce(backupPath(state, p.pkg, p.after), p.stock);
      }
    }
    if (options.snapshot) report.snapshot = snapshot(profile, state);
    for (const p of plans) {
      const current = packageFiles(profile, p.pkg, p.version)?.file ?? null;
      requireState(current === (p.file ?? null) && (!current || fs.readFileSync(current).equals(p.before)),
        "插件在预检后被替换，请停止 DSH 和包管理器再重试");
    }
    for (const p of changes) {
      replaceFile(p.file, p.before, p.after);
      written.push(p);
      requireState(fs.readFileSync(p.file).equals(p.after), "写后校验失败");
    }
    for (const p of changes) {
      p.state = options.action === "revert" ? "revert" : "applied";
      p.detail = "已完成：" + p.detail;
    }
  } catch (error) {
    const unrecovered = [];
    for (const p of written.reverse()) {
      try {
        replaceFile(p.file, p.after, p.before);
        requireState(fs.readFileSync(p.file).equals(p.before), "回滚校验失败");
      } catch {
        unrecovered.push(p.pkg);
      }
    }
    if (unrecovered.length) {
      keepLock = true;
      throw new Error(`回滚未完成：${unrecovered.join(", ")}。已保留 write.lock，停用相关插件并检查备份`);
    }
    throw error;
  } finally {
    fs.closeSync(fd);
    if (!keepLock) fs.unlinkSync(lock);
  }
}

function message(error) {
  if (error.code === "EEXIST") return "文件已存在或另一个操作正在执行，请检查 write.lock";
  if (error.code) return `文件处理失败（${error.code}），请核对路径、权限和插件完整性`;
  if (error instanceof SyntaxError) return "插件 package.json 解析失败";
  return error.message;
}

// 合成夹具通过函数参数提供指纹；CLI 没有跳过校验或覆盖指纹的开关。
export function run(options, reviewed = REVIEWED) {
  options = { action: "check", ...options };
  const report = { ok: false, action: options.action, results: [] };
  const plans = [];
  try {
    requireState(["check", "apply", "revert"].includes(options.action), "操作模式无效");
    const profile = fs.realpathSync.native(options.profile);
    requireState(stat(profile).isDirectory(), "profile 不是目录");
    const state = path.join(profile, STATE);
    if (stat(state)) {
      requireState(stat(state).isDirectory(), "状态目录不能是链接");
      requireState(!stat(path.join(state, "write.lock")), "写锁存在，请先确认没有活动进程");
    }
    for (const [pkg, id] of [[SEARCH, "union-search-route-head"], [BROWSER, "playwright-native"]]) {
      const review = reviewed[pkg];
      try {
        plans.push({ id, pkg, ...plan(profile, state, pkg, review, options) });
      } catch (error) {
        plans.push({ id, pkg, state: "fail", detail: message(error) });
      }
    }
    if (options.action !== "check" && plans.every(p => p.state !== "fail")) {
      commit(profile, state, plans, options, report);
    }
  } catch (error) {
    plans.push({ id: "profile", state: "fail", detail: message(error) });
  }
  report.results = plans.map(({ id, pkg, state, detail }) => ({ id, pkg, state, detail }));
  report.ok = plans.every(p => !["todo", "fail"].includes(p.state));
  return report;
}

const HELP = `用法: node apply-search-patches.mjs [--profile <目录>] [--check | --apply | --revert]
        [--strict] [--json] [--snapshot]
默认只读检查当前目录。写操作必须指定 --profile，--strict 要求已安装搜索插件。
--snapshot 仅限 --apply，显式保留一份可能含凭据的本地明文配置。
--revert 恢复已备份的官方搜索代码，不会重新启用旧的第三方抓取补丁。
退出码: 0 通过/成功，1 未就位或失败，2 参数无效。`;

function parse(argv) {
  const flags = ["check", "apply", "revert", "strict", "snapshot", "json", "help"];
  const options = Object.fromEntries(flags.map(key => [key, { type: "boolean" }]));
  options.profile = { type: "string" };
  const { values, tokens } = parseArgs({ args: argv, options, tokens: true });
  requireState(new Set(tokens.map(t => t.name)).size === tokens.length, "参数重复");
  const modes = ["check", "apply", "revert"].filter(key => values[key]);
  requireState(modes.length < 2, "操作模式互斥");
  const action = modes[0] ?? "check";
  requireState(!(values.snapshot && action !== "apply"), "--snapshot 必须与 --apply 一起使用");
  if (values.profile !== undefined || action !== "check") {
    requireState(values.profile?.trim(), "请显式指定 --profile <目录>");
  }
  return { ...values, action, profile: values.profile ?? process.cwd() };
}

function cli(argv) {
  let options;
  try {
    options = parse(argv);
  } catch (error) {
    const reason = error.code ? "参数无效，请查阅 --help" : error.message;
    if (argv.includes("--json")) console.log(JSON.stringify({ ok: false, error: reason }));
    else console.error(reason + "\n" + HELP);
    return 2;
  }
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  const report = run(options);
  if (options.json) console.log(JSON.stringify(report));
  else {
    for (const r of report.results) console.log(`[${r.state.toUpperCase()}] ${r.id}：${r.detail}`);
    if (report.snapshot) console.log(`[CONF] ${report.snapshot}`);
    if (!report.ok) console.error("检查未通过。请先核对报告和配置，不要启动未验证的搜索栈。");
  }
  return report.ok ? 0 : 1;
}

if (import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
    fs.realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url))) {
  process.exitCode = cli(process.argv.slice(2));
}
