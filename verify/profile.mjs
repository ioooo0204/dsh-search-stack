#!/usr/bin/env node
import fs from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { verifyPackage } from '../config/policy.mjs'
import { run as checkPatch } from '../patches/apply-search-patches.mjs'
import { keys, policy, packageBinding } from './runtime.mjs'

const HELP = 'node verify/profile.mjs --profile <test-profile> [--evidence <observation.local.json>]'
const MAX_AGE_MS = 15 * 60_000
const exactKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))

// Only fixed check names and booleans leave this tool, never input values, paths, stack traces or logs.
export function grade(observation, binding, now = Date.now()) {
  const rejected = [], unverified = []
  const result = () => ({
    status: rejected.length ? 'rejected' : unverified.length ? 'unverified' : 'ready',
    rejected, unverified,
  })
  if (observation === undefined) {
    unverified.push('runtimeEvidence')
    return result()
  }
  if (!exactKeys(observation, ['schema', 'observedAt', 'binding', 'checks']) ||
    observation.schema !== 'dsh-web-observation/v1' || !Number.isSafeInteger(observation.observedAt) ||
    !exactKeys(observation.checks, keys) ||
    !keys.every(k => [true, false, null].includes(observation.checks[k]))) {
    rejected.push('evidenceFormat')
    return result()
  }
  if (observation.binding === null) unverified.push('packageBinding')
  else if (typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding) || observation.binding !== binding) {
    rejected.push('packageBinding')
  }
  const age = now - observation.observedAt
  if (age < 0) rejected.push('futureObservation')
  if (age > MAX_AGE_MS) unverified.push('expiredObservation')
  for (const key of keys) {
    if (observation.checks[key] === false) rejected.push(key)
    if (observation.checks[key] === null) unverified.push(key)
  }
  return result()
}

function readEvidence(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > 16 * 1024) throw new Error()
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
  const data = JSON.parse(text)
  // Only the compact output of JSON.stringify(observe(ctx)); reject duplicate keys and log wrappers.
  if (JSON.stringify(data) !== text) throw new Error()
  return data
}

export function inspect(profile, evidence) {
  const denied = code => ({ status: 'rejected', rejected: [code], unverified: ['runtimeEvidence'] })
  let binding
  try {
    const patch = checkPatch({ profile, action: 'check', strict: true })
    if (!patch.ok || !patch.results.some(item => item.pkg === policy.searchPackage && item.state === 'ok')) {
      return denied('patchState')
    }
    const pkg = join(fs.realpathSync.native(profile), 'node_modules', policy.searchPackage)
    verifyPackage(policy, pkg)
    binding = packageBinding(join(pkg, 'package.json'))
  } catch { return denied('packageAudit') }
  try {
    return grade(evidence === undefined ? undefined : readEvidence(evidence), binding)
  } catch { return denied('evidenceFormat') }
}

function cli(args) {
  let values
  try {
    const parsed = parseArgs({ args, tokens: true, options: {
      profile: { type: 'string' }, evidence: { type: 'string' }, help: { type: 'boolean' },
    } })
    values = parsed.values
    if (Object.keys(values).length !== parsed.tokens.length) throw new Error()
    if (values.help && args.length === 1) {
      console.log(HELP)
      return 0
    }
    if (values.help || !values.profile?.trim() || (values.evidence !== undefined && !values.evidence.trim())) throw new Error()
  } catch {
    console.error(HELP)
    return 2
  }
  const report = inspect(values.profile, values.evidence)
  console.log(JSON.stringify({ ...report, scope: 'isolated-web-baseline-only', billingVerified: false }))
  return { ready: 0, rejected: 1, unverified: 3 }[report.status]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2))
}
