import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { readShippedInventory, renderConfig, validatePolicy, verifyPackage } from './policy.mjs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const policy = JSON.parse(read('zero-cost-policy.json'))
const inventorySource = ids => `const ALL_ENGINES = [\n${ids.map(id => JSON.stringify(id)).join(',\n')}\n];\n`

test('managed web config admits exactly the four audited engines', () => {
  const baseline = renderConfig(policy)
  assert.equal(baseline, read('cordis-snippet.yml'))
  const disabled = baseline.split('    disabledEngines:\n')[1].match(/(?<=^      - )[a-z0-9_-]+$/gm)
  assert.equal(policy.engineInventory.length, 70)
  assert.equal(disabled.length, 66)
  assert.ok(disabled.includes('bing_browser'))
  assert.deepEqual(policy.engineInventory.filter(id => !disabled.includes(id)).sort(), ['bing', 'ddg', 'mwmbl', 'so360'])
  assert.match(baseline, /searchProvider: ddg\n    fetchProvider: http/)
  assert.match(baseline, /- id: tool-web\n  disabled: false/)
  assert.match(baseline, /blockSystemSearch: true\n    autoRestoreOnDispose: false/)
  assert.match(baseline, /- id: web-search-deepseek\n  disabled: true\n- id: web-deepseek-api\n  disabled: true/)
  assert.match(baseline, /httpsProxy: ""\n    engineEgress:\n      bing: direct\n      so360: direct\n      ddg: direct\n      mwmbl: direct/)
  assert.match(baseline, /legacyYamlMigrated: true/)
  assert.match(baseline, /fallbackOn: \[invalid-response\]/)
  assert.doesNotMatch(baseline, /fallbackOrder|ApiKey|_API_KEY/)
})

test('policy rejects duplicate, unknown, billed, or YAML-unsafe selections', () => {
  assert.throws(() => validatePolicy({ ...policy, engineInventory: [...policy.engineInventory, 'bing'] }), /Invalid/)
  assert.throws(() => validatePolicy({ ...policy, allowedEngines: ['bing', 'so360', 'ddg', 'firecrawl'] }), /allowlist/)
  assert.throws(() => validatePolicy({ ...policy, engineInventory: ['bogus: true'] }), /Invalid/)
  assert.throws(() => validatePolicy({ ...policy, openPlatformSearch: ['unreviewed'] }), /Unaudited/)
})

test('inventory reader resolves the audited spread and rejects unsupported syntax', () => {
  const source = 'const BROWSER_TIER_ENGINES = [\r\n  "browser",\r\n];\r\n'
    + 'const ALL_ENGINES = [\r\n  "ddg",\r\n  ...BROWSER_TIER_ENGINES,\r\n  "bing"\r\n];\r\n'
  assert.deepEqual(readShippedInventory(source), ['ddg', 'browser', 'bing'])
  assert.throws(() => readShippedInventory(source.replace('...BROWSER_TIER_ENGINES', 'runThis()')), /Unrecognized/)
  assert.throws(() => readShippedInventory('/* missing declaration */'), /Cannot find/)
})

test('upstream audit fails on version drift and new engines without executing package code', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-policy-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const manifest = (version) => writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: policy.searchPackage, version }))
  mkdirSync(join(dir, 'lib'))
  const content = (ids, search = 'ddg', fetch = 'union-search') => {
    const registrations = `const provider = { id: "${search}", search() {} };\nctx.web.registerSearchProvider(provider);\nctx.web.registerFetchProvider({ id: "${fetch}", fetch() {} });`
    writeFileSync(join(dir, 'lib', 'index.js'), `throw new Error("MUST NOT RUN");\n${inventorySource(ids)}${registrations}`)
  }
  manifest(policy.searchVersion)
  content(policy.engineInventory)
  assert.doesNotThrow(() => verifyPackage(policy, dir))
  const legacy = policy.engineInventory.filter(id => id !== 'bing_browser')
  content(legacy)
  assert.throws(() => verifyPackage(policy, dir), /missing: bing_browser/)
  manifest('0.41.2')
  assert.doesNotThrow(() => verifyPackage(policy, dir))
  manifest('0.41.4')
  assert.throws(() => verifyPackage(policy, dir), /version unreviewed/)
  manifest(policy.searchVersion)
  content(policy.engineInventory, 'union-search')
  assert.throws(() => verifyPackage(policy, dir), /Host provider registration changed/)
  content([...policy.engineInventory, 'new-unreviewed-engine'])
  assert.throws(() => verifyPackage(policy, dir), /added: new-unreviewed-engine/)
  manifest('99.0.0')
  assert.throws(() => verifyPackage(policy, dir), /version unreviewed/)
})

test('optional integrations require manual enablement and never auto-install a package', () => {
  const profile = JSON.parse(read('package.json'))
  assert.equal(profile.dependencies[policy.searchPackage], policy.searchVersion)
  assert.deepEqual(Object.keys(profile.scripts).sort(), ['patch:search', 'patch:search:check', 'patch:search:revert'])
  assert.ok(Object.values(profile.scripts).every(command => command.includes('--profile .') && command.includes('--strict')))
  const mcp = read('mcp-snippet.yml')
  assert.equal((mcp.match(/disabled: true/g) ?? []).length, 2)
  assert.doesNotMatch(mcp, /disabled: false|npx|@latest|Authorization/)
  const playwright = read('playwright-opt-in.yml')
  for (const setting of ['backend: local', 'shareBrowserContext: false', 'challengeRetries: 0', 'challengeHttpFallback: false']) {
    assert.ok(playwright.includes(setting))
  }
})

test('the actual check command is read-only and rejects unexpected arguments', () => {
  const script = new URL('./policy.mjs', import.meta.url)
  const cwd = new URL('../', script)
  const run = args => spawnSync(process.execPath, ['config/policy.mjs', ...args], { cwd, encoding: 'utf8' })
  assert.match(run([]).stdout, /Config OK/)
  const invalid = run(['--wrte'])
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /Usage/)
})
