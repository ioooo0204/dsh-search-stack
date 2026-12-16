/**
 * Read-only checks for an already-running, isolated DSH 0.3.0-rc.2 host.
 * No search, fetch, credential lookup, settings mutation or startup.
 */
import { createHash } from 'node:crypto'
import { realpathSync, statSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PROVIDER_IDS, validatePolicy } from '../config/policy.mjs'

export const policy = JSON.parse(readFileSync(new URL('../config/zero-cost-policy.json', import.meta.url), 'utf8'))
validatePolicy(policy)
const hostVersion = policy.hostVersion
const searchId = 'web-search-free'
const rows = {
  web: ['@deepseek-ai/dsh-web', false],
  'tool-web': ['@deepseek-ai/dsh-tool-web', false],
  'web-fetch-http': ['@deepseek-ai/dsh-web-fetch-http', false],
  [searchId]: [policy.searchPackage, false],
  'web-search-deepseek': ['@deepseek-ai/dsh-web-search-deepseek', true],
  'web-deepseek-api': ['@deepseek-ai/dsh-web-deepseek-api', true],
}

export const keys = ['webRows', 'hostedDisabled', 'versions', 'providerRegistry', 'providerPins',
  'providerSelection', 'multiMode', 'activationGuards', 'engineFence', 'directEgress', 'fallback', 'platforms']
const known = (callback) => {
  try { return callback() ?? null } catch { return null }
}
function all(values) {
  return values.includes(false) ? false : values.every(value => value === true) ? true : null
}
function equals(actual, expected) {
  return actual == null ? null : actual === expected
}
function exactSet(value, expected) {
  if (value == null) return null
  return Array.isArray(value) && value.length === expected.length &&
    new Set(value).size === value.length && value.every(id => expected.includes(id))
}

// Bind the result to the resolved package, including pnpm links, without returning a local path.
// The fingerprint associates observations; it is not authentication or proof of a charge.
export function packageBinding(manifestPath) {
  const manifest = realpathSync.native(manifestPath)
  const file = realpathSync.native(join(dirname(manifest), 'lib', 'index.js'))
  const stat = statSync(file, { bigint: true })
  if (!stat.isFile()) throw new Error('Non-file plugin entry')
  return createHash('sha256').update(JSON.stringify([
    manifest, file, String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs), policy,
  ])).digest('hex')
}

function collectRows(ctx, checks) {
  const entries = Array.from(ctx.loader.entries())
  let binding = null
  const active = [], disabled = [], versions = []
  for (const [id, [name, off]] of Object.entries(rows)) {
    const matches = entries.filter(entry => entry.options?.id === id)
    const states = off ? disabled : active
    if (matches.length !== 1) {
      states.push(matches.length === 0 ? null : false)
      versions.push(null)
      continue
    }
    const entry = matches[0]
    states.push(known(() => all([equals(entry.options.name, name),
      equals(entry.disabled, off), off ? entry.fiber?.state !== 2 : equals(entry.fiber?.state, 2)])))
    if (off) continue
    const pkg = known(() => ctx.get('pluginPackages').packageOf(name, entry.parent.tree.ctx.baseUrl))
    const supported = id === searchId && pkg?.version != null
      ? pkg.version === policy.searchVersion : equals(pkg?.version, hostVersion)
    versions.push(all([equals(pkg?.name, name), supported]))
    if (id === searchId && pkg?.name === name) binding = known(() => packageBinding(pkg.manifestPath))
  }
  checks.webRows = all(active)
  checks.hostedDisabled = all(disabled)
  checks.versions = all(versions)
  return binding
}

function collectWeb(ctx, checks) {
  const web = ctx.web
  const listing = known(() => web.listProviders())
  // listProviders() includes unavailable entries. Do not count mere registration as selection.
  checks.providerRegistry = known(() => all([
    exactSet(listing?.search?.map(item => item.id), [PROVIDER_IDS.search]),
    exactSet(listing?.fetch?.map(item => item.id), ['http', PROVIDER_IDS.fetch]),
  ]))
  checks.providerPins = all([
    equals(known(() => web.config.searchProvider.get()), PROVIDER_IDS.search),
    equals(known(() => web.config.fetchProvider.get()), 'http'),
  ])
  if (checks.providerRegistry !== true || checks.providerPins !== true) return
  // Version-specific selector calls only inspect availability; never invoke web.search/web.fetch.
  checks.providerSelection = known(() => all([
    equals(web.selectSearchProvider()?.id, PROVIDER_IDS.search),
    equals(web.selectSearchProvider('deepseek-official')?.id, PROVIDER_IDS.search),
    equals(web.selectFetchProvider()?.id, 'http'),
  ]))
}

function collectSettings(ctx, checks) {
  const entries = ctx.settings.describe({ redactSecrets: true }).filter(row => row.ns === searchId)
  if (entries.length !== 1) {
    if (entries.length > 1) checks.multiMode = false
    return
  }
  const config = entries[0].value
  checks.multiMode = equals(config.provider, 'multi')
  checks.activationGuards = all([
    ...['blockSystemSearch', 'legacyYamlMigrated', 'bridgeRestrictLoopback'].map(key => equals(config[key], true)),
    ...['autoRestoreOnDispose', 'browserTierEnabled', 'browserFetchTier', 'fetchTakeover',
      'advanceFetchEnabled', 'advanceFetchAllowPrivate'].map(key => equals(config[key], false)),
  ])
  const disabled = config.disabledEngines
  if (disabled != null) {
    checks.engineFence = Array.isArray(disabled) && new Set(disabled).size === disabled.length &&
      disabled.every(id => policy.engineInventory.includes(id)) &&
      policy.engineInventory.every(id => policy.allowedEngines.includes(id) || disabled.includes(id)) &&
      policy.allowedEngines.some(id => !disabled.includes(id))
  }
  checks.directEgress = all([equals(config.httpsProxy, ''),
    ...policy.allowedEngines.map(id => equals(config.engineEgress?.[id], 'direct'))])
  checks.fallback = all([exactSet(config.fallbackOn, ['invalid-response']), exactSet(config.fallbackOrder, [])])
  checks.platforms = exactSet(config.platforms, policy.openPlatformSearch)
}

// Call after the host Loader has settled. Missing APIs yield null, never optimistic defaults.
export function observe(ctx) {
  const checks = Object.fromEntries(keys.map(key => [key, null]))
  const binding = known(() => collectRows(ctx, checks))
  known(() => collectWeb(ctx, checks))
  known(() => collectSettings(ctx, checks))
  return { schema: 'dsh-web-observation/v1', observedAt: Date.now(), binding, checks }
}
