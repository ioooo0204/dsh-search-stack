import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { grade } from './profile.mjs'
import { observe, policy, packageBinding } from './runtime.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const run = (...args) => spawnSync(process.execPath, [join(here, 'profile.mjs'), ...args], { encoding: 'utf8' })
const secret = 'NEVER_PRINT_THIS_FIXTURE_VALUE'

function fakeHost(t) {
  const dir = fs.mkdtempSync(join(here, '.work-upstream-verify-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const manifestPath = join(dir, 'package.json')
  fs.mkdirSync(join(dir, 'lib'))
  fs.writeFileSync(manifestPath, '{}')
  fs.writeFileSync(join(dir, 'lib', 'index.js'), 'throw new Error("Never import plugin source")')
  const row = (id, module, disabled = false) => ({
    options: { id, name: module }, parent: { tree: { ctx: { baseUrl: 'file:///' } } },
    disabled, fiber: disabled ? undefined : { state: 2 },
  })
  const rows = [
    row('web', '@deepseek-ai/dsh-web'),
    row('web-fetch-http', '@deepseek-ai/dsh-web-fetch-http'),
    row('web-search-free', 'dsh-union-search'),
    row('web-search-deepseek', '@deepseek-ai/dsh-web-search-deepseek', true),
    row('web-deepseek-api', '@deepseek-ai/dsh-web-deepseek-api', true),
  ]
  const settings = {
    provider: 'multi', blockSystemSearch: true, legacyYamlMigrated: true, bridgeRestrictLoopback: true,
    autoRestoreOnDispose: false, browserTierEnabled: false, browserFetchTier: false, fetchTakeover: false,
    advanceFetchEnabled: false, advanceFetchAllowPrivate: false,
    httpsProxy: '', engineEgress: Object.fromEntries(policy.allowedEngines.map(id => [id, 'direct'])),
    fallbackOn: ['invalid-response'], fallbackOrder: [], platforms: [...policy.openPlatformSearch],
    disabledEngines: policy.engineInventory.filter(id => !policy.allowedEngines.includes(id)),
    privateValue: secret,
  }
  const host = {
    loader: { entries: () => rows },
    get(name) {
      if (name !== 'pluginPackages') throw new Error(secret)
      return { packageOf: name => ({ name, manifestPath, version: name === 'dsh-union-search' ? '0.41.2' : '0.2.2-rc.5' }) }
    },
    settings: { describe(options) {
      assert.deepEqual(options, { redactSecrets: true })
      return [{ ns: 'web-search-free', value: settings }, { ns: 'other', value: secret }]
    } },
    web: {
      listProviders: () => ({ search: [{ id: 'ddg' }], fetch: [{ id: 'union-search' }, { id: 'http' }] }),
      config: { searchProvider: { get: () => 'ddg' }, fetchProvider: { get: () => 'http' } },
      selectSearchProvider: () => ({ id: 'ddg' }), selectFetchProvider: () => ({ id: 'http' }),
      search() { assert.fail('Do not search') }, fetch() { assert.fail('Do not fetch') },
    },
  }
  return { dir, settings, host, rows, manifestPath, binding: packageBinding(manifestPath) }
}

test('runtime: correct host ddg, plugin multi and native http are distinct; collection is redacted', t => {
  const { host, binding, settings } = fakeHost(t)
  const data = observe(host)
  assert.equal(data.binding, binding)
  assert.equal(grade(data, binding).status, 'ready')
  assert.ok(!JSON.stringify(data).includes(secret))
  settings.provider = 'ddg'
  assert.deepEqual(grade(observe(host), binding).rejected, ['multiMode'])
  settings.provider = 'multi'
  host.web.config.searchProvider.get = () => 'union-search'
  assert.ok(grade(observe(host), binding).rejected.includes('providerPins'))
})

test('runtime: registered hosted provider, enabled billing row and bad route fail independently', t => {
  const { host, binding, rows } = fakeHost(t)
  host.web.selectSearchProvider = route => ({ id: route ? 'deepseek-official' : 'ddg' })
  assert.deepEqual(grade(observe(host), binding).rejected, ['providerSelection'])
  rows[4].disabled = false
  const registry = host.web.listProviders()
  registry.fetch.push({ id: 'deepseek-fetch-api' })
  host.web.listProviders = () => registry
  const report = grade(observe(host), binding)
  assert.deepEqual(report.rejected, ['hostedDisabled', 'providerRegistry'])
  assert.equal(report.status, 'rejected')
})

test('runtime: version, legacy migration, egress and fallback drift are blocking', t => {
  const { host, binding, settings } = fakeHost(t)
  host.get = () => ({ packageOf: name => ({ name, version: 'future' }) })
  settings.legacyYamlMigrated = false
  settings.httpsProxy = secret
  settings.fallbackOrder = ['firecrawl']
  const report = grade(observe(host), binding)
  assert.deepEqual(report.rejected, ['versions', 'activationGuards', 'directEgress', 'fallback'])
  assert.ok(!JSON.stringify(report).includes(secret))
})

test('runtime: disabling more is allowed, missing a billed ID or disabling every engine is not', t => {
  const { host, binding, settings } = fakeHost(t)
  settings.disabledEngines.push('bing')
  assert.equal(grade(observe(host), binding).status, 'ready')
  settings.disabledEngines = settings.disabledEngines.filter(name => name !== 'firecrawl')
  assert.deepEqual(grade(observe(host), binding).rejected, ['engineFence'])
  settings.disabledEngines = [...policy.engineInventory]
  assert.deepEqual(grade(observe(host), binding).rejected, ['engineFence'])
})

test('runtime: absent services, missing evidence and stale observations cannot turn green', t => {
  const { host, binding } = fakeHost(t)
  assert.equal(grade(undefined, binding).status, 'unverified')
  assert.equal(grade(observe({}), binding).status, 'unverified')
  const captured = observe(host)
  assert.equal(grade(captured, binding, captured.observedAt + 901_000).status, 'unverified')
  assert.equal(grade(captured, binding, captured.observedAt - 1).status, 'rejected')
  host.settings.describe = () => { throw new Error(secret) }
  const result = observe(host)
  assert.ok(!JSON.stringify(result).includes(secret))
  assert.equal(grade(result, binding).status, 'unverified')
})

test('runtime: package mutation invalidates evidence; nonboolean or extra fields are not accepted', t => {
  const { host, binding, manifestPath, dir } = fakeHost(t)
  const data = observe(host)
  fs.appendFileSync(join(dir, 'lib', 'index.js'), ' changed')
  assert.deepEqual(grade(data, packageBinding(manifestPath)).rejected, ['packageBinding'])
  assert.deepEqual(grade({ ...data, [secret]: true }, binding).rejected, ['evidenceFormat'])
  data.checks.providerPins = 'true'
  assert.deepEqual(grade(data, binding).rejected, ['evidenceFormat'])
})

test('runtime CLI: no implicit target, duplicate and unknown arguments rejected, missing plugin never accepted', t => {
  const { dir } = fakeHost(t)
  assert.equal(run().status, 2)
  assert.equal(run('--profile', dir, '--profile', dir).status, 2)
  assert.equal(run('--profile', dir, '--apply').status, 2)
  const before = fs.readdirSync(dir)
  const rejected = run('--profile', dir, '--evidence', join(dir, secret))
  assert.equal(rejected.status, 1)
  assert.equal(JSON.parse(rejected.stdout).billingVerified, false)
  assert.deepEqual(JSON.parse(rejected.stdout).rejected, ['patchState'])
  assert.ok(!rejected.stdout.includes(secret) && !rejected.stderr.includes(dir))
  assert.deepEqual(fs.readdirSync(dir), before)
})
