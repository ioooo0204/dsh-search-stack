// Offline, fixed workload. Never call the URLs or print the user's result data.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, fields, policy, read, round, states, urlKey } from './common.mjs'

const corpus = read(new URL('cases.json', import.meta.url))

export function score(run) {
  fields(run, ['schema', 'kind', 'recordedSpendZero', 'rows'], 'run fields')
  check(run.schema === 1 && ['observed', 'synthetic'].includes(run.kind) &&
    typeof run.recordedSpendZero === 'boolean' && Array.isArray(run.rows), 'run metadata')
  const ids = [...corpus.search, ...corpus.fetch].map(c => c.id)
  const byId = new Map(run.rows.map(r => [r?.id, r]))
  check(run.rows.length === ids.length && ids.every(id => byId.has(id)), 'include every case exactly once')
  const violations = []
  const timings = []
  const outcomes = Object.fromEntries(states.map(s => [s, 0]))
  const ranks = {}
  let hits = 0, rr = 0, resultCount = 0, duplicates = 0, complete = 0
  for (const id of ids) {
    const r = byId.get(id)
    const task = corpus.search.find(c => c.id === id)
    const common = ['id', 'ms', 'outcome', 'providers']
    fields(r, common.concat(task ? ['urls'] : ['status', 'complete']), id + ' fields')
    check(states.includes(r.outcome), id + ' outcome')
    const skipped = r.outcome === 'skipped'
    const ok = r.outcome === 'ok'
    check(skipped ? r.ms === null : Number.isSafeInteger(r.ms) && r.ms >= 0, id + ' latency')
    if (!skipped) timings.push(r.ms)
    outcomes[r.outcome]++
    const p = r.providers
    check(Array.isArray(p) && p.every(v => typeof v === 'string' && v.trim()) &&
      new Set(p).size === p.length && (!skipped || p.length === 0), id + ' provider list')
    const allowed = task ? policy.allowedEngines : ['http', 'playwright']
    if (!skipped && (!p.length || p.some(v => !allowed.includes(v)) || (!task && p.length !== 1))) {
      violations.push(id)
    }
    if (task) {
      check(Array.isArray(r.urls) && r.urls.length <= 3 && (ok || r.urls.length === 0), id + ' urls')
      const keys = r.urls.map(urlKey)
      const acceptable = new Set(task.accept.map(urlKey))
      const rank = keys.findIndex(key => acceptable.has(key)) + 1
      ranks[id] = rank || null
      if (rank) { hits++; rr += 1 / rank }
      resultCount += keys.length
      duplicates += keys.length - new Set(keys).size
    } else {
      const status = r.status
      const success = Number.isInteger(status) && status >= 200 && status < 300
      check(typeof r.complete === 'boolean' && (!r.complete || ok) &&
        (status === null || (Number.isInteger(status) && status >= 100 && status <= 599)) &&
        (!skipped || status === null) && (!ok || success) &&
        (status !== 429 || r.outcome === 'rate-limited'), id + ' fetch evidence')
      if (r.complete) complete++
    }
  }
  timings.sort((a,b) => a - b)
  const percentile = p => timings[Math.ceil(timings.length * p) - 1] ?? null
  return {
    kind: run.kind,
    costPolicy: { passed: timings.length > 0 && run.recordedSpendZero && violations.length === 0,
      recordedSpendZero: run.recordedSpendZero, unverifiedProvidersAt: violations },
    attempted: timings.length, total: ids.length, outcomes,
    search: { hitAt3: round(hits / corpus.search.length), mrrAt3: round(rr / corpus.search.length),
      duplicateRate: resultCount ? round(duplicates / resultCount) : null, ranks },
    fetch: { complete, total: corpus.fetch.length, completionRate: round(complete / corpus.fetch.length) },
    latencyMs: { p50: percentile(0.5), p95: percentile(0.95) }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    check(process.argv.length === 3, 'usage: node docs/benchmark/score.mjs <run.json>')
    const result = score(read(process.argv[2]))
    console.log(JSON.stringify(result, null, 2))
    if (!result.costPolicy.passed) process.exitCode = 1
  } catch (error) {
    console.error(error.message?.startsWith('Invalid record:') ? error.message : 'Cannot read local JSON record')
    process.exitCode = 2
  }
}
