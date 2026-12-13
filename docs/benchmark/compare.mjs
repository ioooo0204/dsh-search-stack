// Paired offline replay only: the supplied result URLs never leave this process.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, fields, policy, read, round, states, urlKey } from './common.mjs'

const { search } = read(new URL('search-cases.json', import.meta.url))
const languages = ['zh', 'en', 'ja']
const suiteSha256 = createHash('sha256').update(JSON.stringify(search)).digest('hex')
const approved = new Set(policy.allowedEngines)

export function template(mode, engine = null) {
  check((mode === 'single' && approved.has(engine)) || (mode === 'multi' && engine === null),
    'use --template single <approved engine> or --template multi')
  return {
    schema: 2, kind: 'observed', suiteSha256, mode, engine, recordedSpendZero: false,
    rows: search.map(({ id, query }) => ({ id, query, outcome: 'skipped', ms: null, providers: [], urls: [] }))
  }
}

function analyze(run, mode, baselineEngine) {
  fields(run, ['schema', 'kind', 'suiteSha256', 'mode', 'engine', 'recordedSpendZero', 'rows'], mode + ' fields')
  check(run.schema === 2 && run.suiteSha256 === suiteSha256, mode + ' corpus mismatch; regenerate both templates')
  check(run.mode === mode && (mode === 'single' ? approved.has(run.engine) : run.engine === null), mode + ' arm')
  check(typeof run.recordedSpendZero === 'boolean' && ['observed', 'synthetic'].includes(run.kind), mode + ' metadata')
  check(Array.isArray(run.rows) && run.rows.length === search.length, mode + ' must include all cases')
  const byId = new Map(run.rows.map(row => [row?.id, row]))
  const unverifiedProvidersAt = []
  const rows = search.map(({ id, query, lang, accept }) => {
    const r = byId.get(id)
    const where = mode + ' ' + id
    fields(r, ['id', 'query', 'outcome', 'ms', 'providers', 'urls'], where + ' missing, duplicate or invalid row')
    check(r.query === query && states.includes(r.outcome), where + ' query or outcome')
    const skipped = r.outcome === 'skipped'
    check(skipped ? r.ms === null : Number.isSafeInteger(r.ms) && r.ms >= 0, where + ' latency')
    const p = r.providers
    check(Array.isArray(p) && p.every(v => typeof v === 'string' && v.trim()) &&
      new Set(p).size === p.length && (!skipped || p.length === 0), where + ' provider list')
    // Record actual attempted routes, not a tool id, anticipated configuration or success-only list.
    const wrongArm = mode === 'single' ? p.length !== 1 || p[0] !== run.engine : p.length < 2 || !p.includes(baselineEngine)
    if (!skipped && (wrongArm || p.some(engine => !approved.has(engine)))) unverifiedProvidersAt.push(id)
    check(Array.isArray(r.urls) && r.urls.length <= 3 && (r.outcome === 'ok' || r.urls.length === 0), where + ' results')
    const urls = r.urls.map(urlKey)
    const allowed = new Set(accept.map(urlKey))
    return {
      id, lang, skipped, outcome: r.outcome, ms: r.ms, providerCount: p.length,
      rank: urls.findIndex(url => allowed.has(url)) + 1,
      count: urls.length, duplicates: urls.length - new Set(urls).size
    }
  })
  return { rows, gate: { recordedSpendZero: run.recordedSpendZero, unverifiedProvidersAt } }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.ceil(p * sorted.length) - 1] ?? null
}

function arm(rows) {
  const attempted = rows.filter(r => !r.skipped)
  const latencies = attempted.map(r => r.ms)
  const sum = field => rows.reduce((total, r) => total + r[field], 0)
  const hits = rows.filter(r => r.rank > 0).length
  const empty = attempted.filter(r => r.outcome === 'ok' && r.count === 0).length
  const failures = attempted.filter(r => r.outcome !== 'ok').length
  return {
    total: rows.length, attempted: attempted.length, hits,
    hitAt3: round(hits / rows.length),
    mrrAt3: round(rows.reduce((n, r) => n + (r.rank ? 1 / r.rank : 0), 0) / rows.length),
    empty, emptyRate: attempted.length ? round(empty / attempted.length) : null,
    failures, failureRate: attempted.length ? round(failures / attempted.length) : null,
    outcomes: Object.fromEntries(states.map(s => [s, rows.filter(r => r.outcome === s).length])),
    attemptedEngineSlots: sum('providerCount'),
    duplicateRate: sum('count') ? round(sum('duplicates') / sum('count')) : null,
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) }
  }
}

function summarize(before, after) {
  const single = arm(before)
  const multi = arm(after)
  const gained = [], lost = [], elapsed = []
  for (const [i, a] of before.entries()) {
    const b = after[i]
    if (a.skipped) continue
    if (!a.rank && b.rank) gained.push(a.id)
    if (a.rank && !b.rank) lost.push(a.id)
    elapsed.push(b.ms - a.ms)
  }
  return {
    single, multi, gained, lost,
    netHitAt3Delta: round((gained.length - lost.length) / before.length),
    medianPairedDeltaMs: percentile(elapsed, 0.5)
  }
}

export function compare(baseline, candidate) {
  const a = analyze(baseline, 'single')
  const b = analyze(candidate, 'multi', baseline.engine)
  check(baseline.kind === candidate.kind, 'do not mix synthetic and observed records')
  check(a.rows.every((r, i) => r.skipped === b.rows[i].skipped), 'both arms must skip the same cases')
  const skipped = a.rows.filter(r => r.skipped).map(r => r.id)
  const passed = skipped.length < search.length &&
    [a, b].every(x => x.gate.recordedSpendZero && !x.gate.unverifiedProvidersAt.length)
  const result = {
    kind: baseline.kind, suiteSha256, singleEngine: baseline.engine,
    coverage: { paired: search.length - skipped.length, total: search.length, skipped },
    recordGate: { passed, single: a.gate, multi: b.gate }
  }
  // Missing provenance or no attempted pairs: never emit a persuasive quality comparison.
  if (!passed) return result
  result.overall = summarize(a.rows, b.rows)
  result.byLanguage = Object.fromEntries(languages.map(lang => [lang,
    summarize(a.rows.filter(r => r.lang === lang), b.rows.filter(r => r.lang === lang))]))
  return result
}

export function demo() {
  const single = template('single', 'bing')
  const multi = template('multi')
  for (const run of [single, multi]) {
    run.kind = 'synthetic'
    run.recordedSpendZero = true
    for (const [i, row] of run.rows.entries()) {
      const isMulti = run.mode === 'multi'
      const success = isMulti ? i % 3 !== 0 : i % 2 === 0
      const failure = i === (isMulti ? 9 : 5)
      Object.assign(row, {
        ms: failure ? 5000 : (isMulti ? 520 : 340) + i * 10,
        providers: isMulti ? ['bing', 'ddg', 'mwmbl'] : ['bing'],
        outcome: failure ? 'timeout' : 'ok',
        urls: success ? [search[i].accept[0]] : []
      })
    }
  }
  return compare(single, multi)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    let result
    if (args.length === 1 && args[0] === '--demo') result = demo()
    else if (args[0] === '--template') {
      check(args.length === (args[1] === 'single' ? 3 : 2), 'usage: --template single <engine> | --template multi')
      result = template(args[1], args[2])
    } else {
      check(args.length === 2 && args.every(arg => !arg.startsWith('--')),
        'usage: node docs/benchmark/compare.mjs <single.json> <multi.json> | --demo | --template <mode> [engine]')
      result = compare(read(args[0]), read(args[1]))
    }
    console.log(JSON.stringify(result, null, 2))
    if (result.recordGate?.passed === false) process.exitCode = 1
  } catch (error) {
    console.error(error.message?.startsWith('Invalid record:') ? error.message : 'Cannot read local JSON record')
    process.exitCode = 2
  }
}
