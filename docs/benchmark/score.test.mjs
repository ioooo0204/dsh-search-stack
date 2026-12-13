import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { score } from './score.mjs'

const sample = () => JSON.parse(readFileSync(new URL('example.json', import.meta.url), 'utf8'))
const file = name => fileURLToPath(new URL(name, import.meta.url))

test('synthetic CLI run reports missing ranks, tail latency and duplicate URLs', () => {
  const res = spawnSync(process.execPath, [file('score.mjs'), file('example.json')],
    { encoding: 'utf8', timeout: 8000 })
  assert.equal(res.status, 0, res.stderr)
  const report = JSON.parse(res.stdout)
  assert.equal(report.kind, 'synthetic')
  assert.equal(report.costPolicy.passed, true)
  assert.equal(report.search.hitAt3, 0.75)
  assert.equal(report.search.mrrAt3, 0.5)
  assert.equal(report.search.duplicateRate, 0.1667)
  assert.equal(report.search.ranks['arxiv-zh'], null)
  assert.equal(report.fetch.completionRate, 0.5)
  assert.deepEqual(report.latencyMs, { p50: 410, p95: 5000 })
})

test('no provider, billing, additional engine or hidden fetch service passes the gate', () => {
  const data = sample()
  data.rows[0].providers.push('paid')
  data.rows[1].providers = []
  data.rows[4].providers = ['http', 'unknown']
  assert.deepEqual(score(data).costPolicy.unverifiedProvidersAt, ['mdn-zh', 'rust-en', 'html'])
  assert.equal(score(data).costPolicy.passed, false)
  assert.equal(score({ ...sample(), recordedSpendZero: false }).costPolicy.passed, false)
})

test('skip and failures stay in the denominator, unknown is never counted as time zero', () => {
  const data = sample()
  for (const row of data.rows) {
    Object.assign(row, { ms: null, providers: [], outcome: 'skipped' })
    if (row.urls) row.urls = []
    else Object.assign(row, { status: null, complete: false })
  }
  const report = score(data)
  assert.equal(report.attempted, 0)
  assert.equal(report.costPolicy.passed, false)
  assert.equal(report.search.hitAt3, 0)
  assert.equal(report.search.duplicateRate, null)
  assert.equal(report.fetch.completionRate, 0)
  assert.deepEqual(report.latencyMs, { p50: null, p95: null })
})

test('rejects duplicate, missing, malformed, or contradictory records', () => {
  for (const change of [
    rows => rows.pop(), rows => { rows[0] = rows[1] }, rows => { rows[0].ms = -1 },
    rows => { rows[0].urls.push('https://docs.example.org/') },
    rows => { rows[0].urls = ['not a URL'] }, rows => { rows[0].outcome = 'denied' },
    rows => { rows[4].status = 403 }, rows => { rows[5].complete = true },
    rows => { rows[4].status = 429 }, rows => { rows[4].unexpected = true }
  ]) {
    const data = sample()
    change(data.rows)
    assert.throws(() => score(data), /Invalid record/)
  }
})

test('a domain substring or an extra query parameter is not an authoritative hit', () => {
  const data = sample()
  data.rows[1].urls = [
    'https://doc.rust-lang.org.example.org/book/ch04-01-what-is-ownership.html',
    'https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html?part=3'
  ]
  assert.equal(score(data).search.ranks['rust-en'], null)
})
