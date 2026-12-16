import { readFileSync, existsSync } from 'node:fs'
import { digest, files, validVersion } from '../research/audit.mjs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { policy } from './runtime.mjs'
import { verifyPackage } from '../config/policy.mjs'
import { run } from '../patches/apply-search-patches.mjs'

const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''))

// Do not load the desktop's JS, environment, YAML or account data for a disk check.
export function diagnose(profile, runtime, {standalone=false}={}) {
  const checks = {}
  function check(key, test) {
    try { checks[key] = test() === true } catch { checks[key] = false }
  }
  const root = join(profile, 'local-research')
  const independent=standalone || existsSync(root)
  const versions={}
  const ids=['dsh', 'dsh-base', 'dsh-web', 'dsh-tool-web', 'dsh-web-fetch-http', 'dsh-settings']
  if(independent)ids.push('dsh-tools')
  for (const id of ids) {
    check(id, () => {
      const pkg = manifest(join(runtime, 'node_modules', '@deepseek-ai', id))
      if(pkg.name !== '@deepseek-ai/' + id || !validVersion(pkg.version))return false
      versions[id]=pkg.version
      return independent || pkg.version === policy.hostVersion
    })
  }
  if(independent)check('webPackageSet',()=>['dsh-tool-web','dsh-web-fetch-http'].every(id=>versions[id]===versions['dsh-web']))
  let patch={results:[]}
  if(!independent){
  const name = policy.searchPackage
  const plugin = join(profile, 'node_modules', name)
  check('profilePin', () => {
    const pkg = manifest(profile)
    return pkg.dependencies?.[name] === policy.searchVersion &&
      pkg.dsh.profile.bundles.filter(x => x === name).length === 1
  })
  check('noAutoPatch', () => Object.entries(manifest(profile).scripts ?? {}).every(([key, value]) =>
    !/^(pre|post)?(install|update|prepare)$/.test(key) || !/apply-search-patches|patch:search/.test(value)))
  check('searchVersion', () => manifest(plugin).version === policy.searchVersion)
  check('inventoryAndProviders', () => {
    verifyPackage(policy, plugin)
    return true
  })
  patch = run({ profile, action: 'check', strict: true })
  check('patchAndBackup', () => patch.ok)
  }
  if(independent){
    check('researchDependencies', () => Object.entries(manifest(fileURLToPath(new URL('../research/', import.meta.url))).dependencies).every(([name, version]) =>
      manifest(profile).dependencies?.[name]===version && manifest(join(profile, 'node_modules', name)).version === version))
  }
  if (existsSync(root)) {
    check('installedFiles', () => {
      const pin = JSON.parse(readFileSync(join(root, 'data/install.json'), 'utf8'))
      return pin.digest === digest(root) && validVersion(pin.host)
    })
    check('currentSource', () => [...files.map(f=>'research/'+f),'mcp/arxiv-mcp.mjs'].every(f =>
      readFileSync(join(root, f),'utf8').replaceAll('\r\n','\n') ===
      readFileSync(new URL('../'+f,import.meta.url),'utf8').replaceAll('\r\n','\n')))
  }
  return { scope: 'disk-only', ok: Object.values(checks).every(Boolean), checks,
    ...(independent?{versions,versionChanged:Object.values(versions).some(v=>v!==policy.hostVersion)}:{}),
    patches: patch.results.map(({ id, state }) => ({ id, state })) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, tokens } = parseArgs({ tokens: true, options: {
      profile: { type: 'string' }, runtime: { type: 'string' },
    } })
    if (tokens.length !== 2 || !values.profile?.trim() || !values.runtime?.trim()) throw new Error()
    const result = diagnose(values.profile, values.runtime)
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.ok ? 0 : 1
  } catch {
    console.error('Usage: npm run doctor -- --profile <profile> --runtime <desktop-runtime>')
    process.exitCode = 2
  }
}
