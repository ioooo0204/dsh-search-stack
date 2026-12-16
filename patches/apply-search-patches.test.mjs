import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run, upgradeSearch, nativePlaywright } from "./apply-search-patches.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "apply-search-patches.mjs");
const SEARCH = "dsh-union-search";
const BROWSER = "dsh-web-fetch-playwright";
const policy = JSON.parse(fs.readFileSync(new URL("../config/zero-cost-policy.json", import.meta.url)));
const sha = data => createHash("sha256").update(data).digest("hex");

// 缩小的离线夹具，不依赖本机 DSH、网络或上游包。只执行本测试自产的几行模块代码。
const stock = [
  `const ALL_ENGINES = ${JSON.stringify([...policy.engineInventory, "future-paid"])};`,
  'const TIME_ENGINES = ["ddg", "future-paid"];',
  'const normalizeDisabledEngines = list => Array.isArray(list) ? list : [];',
  "function effectiveDisabledEngines(cfg) {",
  "  return [];",
  "}",
  "function routeEngines(query) {",
  '\tconst routeHead = /[\\u4e00-\\u9fff\\u3040-\\u30ff\\uac00-\\ud7af]/.test(String(query ?? "")) ? [',
  '\t\t"bing",', '\t\t"baidu",', '\t\t"so360",', '\t\t"aliyun",', '\t\t"anysearch"',
  '\t] : [', '\t\t"bing",', '\t\t"exa",', '\t\t"tavily"', '\t];',
  "\tconst head = routeHead;",
  "\treturn head;",
  "}",
  "export { routeEngines, effectiveDisabledEngines };",
].join("\n");
const legacy = stock.replace('"baidu",\n', '"firecrawl",\n');
const patched = upgradeSearch(stock);
const oldBrowser = [
  "/**", " * Firecrawl 匿名抓取兜底。", " */", "// legacy helper (inert)",
  "var PlaywrightFetchProvider = class {", "\tasync fetch() {", "\t\ttry {",
  '\t\t\tdeadline.signal.addEventListener("abort", onAbort, { once: true });',
  "\t\t\t// legacy handling (inert)",
  "\t\t} catch (error) {", "\t\t\t// legacy catch (inert)", "\t\t}", "\t}",
  "\t/** next method */", "};",
].join("\n");
const browser = nativePlaywright(oldBrowser);
const reviewed = {
  [SEARCH]: { version: "0.41.2", stock: sha(stock), legacy: sha(legacy), patched: sha(patched) },
  [BROWSER]: { version: "0.2.23", stock: sha(browser), legacy: sha(oldBrowser) },
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(HERE, ".test-dsh-"));
  t.after(() => {
    const resolved = fs.realpathSync.native(dir);
    assert.equal(path.dirname(resolved), fs.realpathSync.native(HERE));
    assert.match(path.basename(resolved), /^\.test-dsh-[A-Za-z0-9]+$/);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  });
  const profile = path.join(dir, "profile 桌面");
  fs.mkdirSync(profile);
  const install = (name, source, version = reviewed[name].version) => {
    const root = path.join(profile, "node_modules", name);
    fs.mkdirSync(path.join(root, "lib"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, version, type: "module", main: "lib/index.js" }));
    const file = path.join(root, "lib", "index.js");
    fs.writeFileSync(file, source);
    return file;
  };
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [CLI, "--json", ...args], { cwd: profile, encoding: "utf8", timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.stderr, "");
    return { code: result.status, report: JSON.parse(result.stdout) };
  };
  const execute = (action, options) => run({ profile, action, strict: true, ...options }, reviewed);
  return { dir, profile, state: path.join(profile, ".dsh-search-patches"), install, cli, execute };
}

test("real CLI: default is read-only, strict requires only the search plugin", t => {
  const { cli, profile } = fixture(t);
  const empty = cli();
  assert.equal(empty.code, 0);
  assert.equal(empty.report.action, "check");
  assert.deepEqual(empty.report.results.map(r => r.state), ["skip", "skip"]);
  assert.equal(cli("--strict").code, 1);
  assert.deepEqual(fs.readdirSync(profile), []);
});

test("real CLI: invalid combinations, unknown flags and implicit writes exit 2", t => {
  const { cli, profile } = fixture(t);
  for (const args of [
    ["--chek"], ["--apply"], ["--revert"], ["--snapshot"], ["--check", "--apply"],
    ["--profile", ".", "--apply", "--revert"], ["--profile", ".", "--profile", "."],
    ["--profile", ".", "--check", "--snapshot"], ["--profile", ""],
  ]) {
    assert.equal(cli(...args).code, 2);
  }
  assert.deepEqual(fs.readdirSync(profile), []);
});

test("real CLI: version drift, synthetic code and old markers cannot authorize mutation", t => {
  const { install, cli, state } = fixture(t);
  const file = install(SEARCH, stock, "1.0.0");
  assert.equal(cli("--strict").code, 1);
  const marker = patched + "\n// firecrawlFallbackFetch";
  install(SEARCH, marker);
  for (const action of ["check", "apply", "revert"]) {
    const { code, report } = cli("--profile", ".", "--strict", "--" + action);
    assert.equal(code, 1);
    assert.equal(report.results[0].state, "fail");
    assert.match(report.results[0].detail, /SHA-256/);
  }
  assert.equal(fs.readFileSync(file, "utf8"), marker);
  assert.equal(fs.existsSync(state), false);
});

test("language, custom order, time range, disabled intersection and explicit-engine gates", async () => {
  const { routeEngines, effectiveDisabledEngines } = await import("data:text/javascript;base64," + Buffer.from(patched).toString("base64"));
  const allowed = policy.allowedEngines;
  for (const query of ["检索", "かな", "カナ", "한글", "𠀋"]) assert.deepEqual(routeEngines(query), allowed);
  assert.deepEqual(routeEngines("docs"), ["ddg", "bing", "mwmbl", "so360"]);
  assert.deepEqual(routeEngines("资料", { timeRange: true }), ["ddg", "bing", "so360", "mwmbl"]);
  const fallbackOrder = ["future-paid", "tavily", "mwmbl", "mwmbl", "other", "bing"];
  assert.deepEqual(routeEngines("资料", { fallbackOrder, disabledEngines: ["bing"] }), ["mwmbl", "so360", "ddg"]);
  assert.deepEqual(routeEngines("docs", { fallbackOrder, disabledEngines: allowed }), []);
  const blocked = new Set(effectiveDisabledEngines({ disabledEngines: ["bing"] }));
  assert.ok(blocked.has("future-paid") && blocked.has("deepseek-official") && blocked.has("firecrawl"));
  assert.deepEqual(policy.engineInventory.filter(id => !blocked.has(id)).sort(), ["ddg", "mwmbl", "so360"]);
});

test("check, apply, idempotent apply and paired revert preserve CRLF/BOM and pnpm hardlinks", t => {
  const { dir, install, execute, state } = fixture(t);
  const original = "\uFEFF" + stock.replaceAll("\n", "\r\n");
  const file = install(SEARCH, original);
  const linked = path.join(dir, "store.js");
  fs.linkSync(file, linked);
  const states = action => execute(action).results.map(r => r.state);
  assert.deepEqual(states("check"), ["todo", "skip"]);
  assert.equal(fs.existsSync(state), false);
  assert.deepEqual(states("apply"), ["applied", "skip"]);
  assert.equal(fs.readFileSync(file, "utf8"), "\uFEFF" + patched.replaceAll("\n", "\r\n"));
  assert.equal(fs.readFileSync(linked, "utf8"), original);
  assert.deepEqual(states("check"), ["ok", "skip"]);
  assert.deepEqual(states("apply"), ["ok", "skip"]);
  assert.equal(fs.readdirSync(path.join(state, "backups")).length, 1);
  assert.deepEqual(states("revert"), ["revert", "skip"]);
  assert.deepEqual(states("revert"), ["ok", "skip"]);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("migration retires the legacy transfer permanently, even on revert", t => {
  const { install, execute } = fixture(t);
  const search = install(SEARCH, legacy);
  const pw = install(BROWSER, oldBrowser);
  assert.equal(execute("revert").ok, false);
  assert.equal(execute("apply").ok, true);
  assert.equal(fs.readFileSync(search, "utf8"), patched);
  assert.equal(fs.readFileSync(pw, "utf8"), browser);
  assert.match(browser, /return await this\.retrieve/);
  assert.doesNotMatch(browser, /legacy|Firecrawl/);
  assert.equal(execute("revert").ok, true);
  assert.equal(fs.readFileSync(search, "utf8"), stock);
  assert.equal(fs.readFileSync(pw, "utf8"), browser);
});

test("partial legacy browser or an incomplete optional installation blocks all changes", t => {
  const { install, execute, state } = fixture(t);
  const search = install(SEARCH, stock);
  const pw = install(BROWSER, oldBrowser.replace("// legacy catch (inert)", ""));
  assert.equal(execute("apply").ok, false);
  fs.unlinkSync(pw);
  assert.equal(execute("apply").ok, false);
  assert.equal(fs.readFileSync(search, "utf8"), stock);
  assert.equal(fs.existsSync(state), false);
});

test("a broken second write rolls back the first without altering the old files", t => {
  const { install, execute, state } = fixture(t);
  const search = install(SEARCH, stock);
  const pw = install(BROWSER, oldBrowser);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === pw) throw new Error("simulated locked bundle");
    return rename(from, to);
  });
  const result = execute("apply");
  assert.equal(result.ok, false);
  assert.match(result.results.at(-1).detail, /simulated locked bundle/);
  assert.equal(fs.readFileSync(search, "utf8"), stock);
  assert.equal(fs.readFileSync(pw, "utf8"), oldBrowser);
  assert.equal(fs.existsSync(path.join(state, "write.lock")), false);
  assert.deepEqual(fs.readdirSync(path.dirname(pw)), ["index.js"]);
});

test("readiness, repeated apply and revert all require an intact paired backup", t => {
  const { install, execute, state } = fixture(t);
  const file = install(SEARCH, stock);
  assert.equal(execute("apply").ok, true);
  const dir = path.join(state, "backups");
  const backup = path.join(dir, fs.readdirSync(dir)[0]);
  fs.writeFileSync(path.join(dir, "latest.bak"), "not a backup");
  fs.writeFileSync(backup, "corrupt");
  for (const action of ["check", "apply", "revert"]) assert.equal(execute(action).ok, false);
  assert.equal(fs.readFileSync(backup, "utf8"), "corrupt");
  fs.unlinkSync(backup);
  for (const action of ["check", "apply", "revert"]) assert.equal(execute(action).ok, false);
  assert.equal(fs.existsSync(backup), false);
  assert.equal(fs.readFileSync(file, "utf8"), patched);
});

test("a failed rollback keeps a diagnostic lock to block the next operation", t => {
  const { install, execute, state, cli } = fixture(t);
  const first = install(SEARCH, stock);
  const second = install(BROWSER, oldBrowser);
  const rename = fs.renameSync;
  let writes = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (++writes > 1) throw new Error("simulated disk failure");
    return rename(from, to);
  });
  const result = execute("apply");
  assert.equal(result.ok, false);
  assert.match(result.results.at(-1).detail, /回滚未完成.*write.lock/);
  const lock = JSON.parse(fs.readFileSync(path.join(state, "write.lock"), "utf8"));
  assert.equal(lock.pid, process.pid);
  assert.equal(lock.action, "apply");
  assert.ok(Number.isFinite(Date.parse(lock.started)));
  assert.equal(fs.readFileSync(first, "utf8"), patched);
  assert.equal(fs.readFileSync(second, "utf8"), oldBrowser);
  for (const mode of ["--check", "--revert", "--apply"]) {
    const { code, report } = cli(mode, "--profile", ".", "--strict");
    assert.equal(code, 1);
    assert.match(report.results[0].detail, /写锁/);
  }
});

test("Node exports must resolve to the audited module, even when main matches", t => {
  const { install, execute, state } = fixture(t);
  const search = install(SEARCH, stock);
  const pw = install(BROWSER, browser);
  const setExports = (file, values) => {
    const manifest = path.join(path.dirname(file), "..", "package.json");
    const data = JSON.parse(fs.readFileSync(manifest, "utf8"));
    fs.writeFileSync(manifest, JSON.stringify({ ...data, exports: { ".": values } }));
  };
  setExports(search, "./lib/index.js");
  const typed = { types: "./lib/types/index.d.ts", default: "./lib/index.js" };
  setExports(pw, { import: "./other.js", ...typed });
  assert.match(execute("apply").results[1].detail, /exports/);
  assert.equal(fs.existsSync(state), false);
  setExports(pw, typed);
  assert.equal(execute("apply").ok, true);
  setExports(search, "./other.js");
  assert.match(execute("check").results[0].detail, /exports/);
});

test("internal pnpm directory links work; external targets and foreign write locks fail closed", t => {
  const { dir, profile, state, install, execute } = fixture(t);
  const file = install(SEARCH, stock);
  const modules = path.join(profile, "node_modules");
  const root = path.join(modules, SEARCH);
  const target = path.join(modules, ".pnpm", SEARCH);
  fs.mkdirSync(path.dirname(target));
  fs.renameSync(root, target);
  fs.symlinkSync(target, root, "junction");
  assert.equal(execute("apply").ok, true);
  assert.equal(fs.readFileSync(file, "utf8"), patched);
  const lock = path.join(state, "write.lock");
  fs.writeFileSync(lock, "busy");
  assert.equal(execute("revert").ok, false);
  assert.equal(fs.readFileSync(lock, "utf8"), "busy");
  fs.unlinkSync(lock);
  fs.unlinkSync(root);
  fs.symlinkSync(dir, root, "junction");
  assert.match(execute("apply").results[0].detail, /超出预期目录/);
  fs.unlinkSync(root);
});

test("snapshots are explicit, local, deduplicated, limited to ten and never logged", t => {
  const { install, execute, state, profile } = fixture(t);
  install(SEARCH, stock);
  const config = path.join(profile, "cordis.patch.yml");
  const dir = path.join(state, "config-snapshots");
  const sentinel = "PRIVATE_FIXTURE_VALUE";
  fs.writeFileSync(config, sentinel);
  assert.equal(execute("apply").ok, true);
  assert.equal(fs.existsSync(dir), false);
  t.mock.method(Date, "now", () => 1_787_888_000_000);
  const save = () => {
    const report = execute("apply", { snapshot: true });
    assert.equal(report.ok, true);
    assert.equal(JSON.stringify(report).includes(sentinel), false);
  };
  save();
  save();
  assert.equal(fs.readdirSync(dir).length, 1);
  fs.writeFileSync(path.join(dir, "cordis.patch.yml.manual"), "keep");
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(config, sentinel + i);
    save();
  }
  save();
  assert.equal(fs.readdirSync(dir).length, 11);
  const newest = fs.readdirSync(dir).filter(name => !name.endsWith(".manual")).sort().at(-1);
  assert.equal(fs.readFileSync(path.join(dir, newest), "utf8"), sentinel + 11);
  assert.equal(fs.readFileSync(path.join(dir, "cordis.patch.yml.manual"), "utf8"), "keep");
});
test("versioned manifests pair each patched entry with its own rollback original", t => {
  const { install, profile, state } = fixture(t);
  const later = stock + "\n// synthetic reviewed maintenance release";
  const newBundle = { version: "0.41.3", stock: sha(later), patched: sha(upgradeSearch(later)) };
  const reviews = { ...reviewed, [SEARCH]: [reviewed[SEARCH], newBundle] };
  const exec = action => run({ profile, action, strict: true }, reviews);
  const entry = install(SEARCH, later, "0.41.3");
  assert.equal(exec("apply").ok, true);
  assert.equal(exec("check").ok, true);
  assert.equal(exec("revert").ok, true);
  assert.equal(fs.readFileSync(entry, "utf8"), later);
  const wrong = install(SEARCH, stock, "0.41.3");
  assert.equal(exec("apply").ok, false);
  assert.equal(fs.readFileSync(wrong, "utf8"), stock);
  assert.ok(fs.existsSync(state));
});

test("0.41.81 adapts dual settings APIs, diversifies results and stops failure replay", async () => {
  const hooks = [
    "async function fetchRawWithRetry() { retryRaw(); }",
    "const SNIPPET_MAX_BY_ENGINE = {};",
    'if (false) {} else if (typeof svc.register === "function") try {} catch {}',
    "for (const { engine, sources } of rawResults) for (const source of sources) {",
    "  output.push({ order: itemSeq++ });",
    "}",
    "function run() {",
    "    try {} catch (error) {",
    "\t\t\t\t\tmultiFailure = error instanceof Error;",
    "\t\t\t\t}",
    "\t\t\tif (result.sources && result.sources.length === 0) {",
    "\t\t\t\tawait new Promise(retryEmpty);",
    "\t\t\t}",
    "\t\t\treturn {};",
    "}",
    '\t\t\t\t\tif (failure.class === "transient" && !failure.rateLimited) retryTransient();',
    "\t\t\t\t\tif (!fallbackOnSet.has(failure.class)) stop();",
  ].join("\n");
  const output = upgradeSearch(stock + "\n" + hooks, "0.41.81");
  assert.match(output, /typeof svc.configure !== "function"/);
  assert.match(output, /throw error;/);
  assert.doesNotMatch(output, /retryRaw|retryEmpty|retryTransient|multiFailure =/);
  assert.match(output, /order: rank \*/);
  assert.throws(() => upgradeSearch(stock, "0.41.81"), /锚点/);
  const code = output.slice(0, output.indexOf("async function fetchRawWithRetry"));
  const { routeEngines } = await import("data:text/javascript," + encodeURIComponent(code));
  assert.deepEqual(routeEngines("中文"), ["so360", "mwmbl", "bing", "ddg"]);
  assert.deepEqual(routeEngines("日本語の検索"), ["mwmbl", "bing", "so360", "ddg"]);
  assert.deepEqual(routeEngines("API", { disabledEngines: ["bing"], fallbackOrder: ["firecrawl", "ddg"] }),
    ["ddg", "mwmbl", "so360"]);
  assert.equal(routeEngines("API", { timeRange: true })[0], "ddg");
});
