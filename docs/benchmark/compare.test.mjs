import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { compare, template } from './compare.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))
const { search } = JSON.parse(readFileSync(join(dir, 'search-cases.json'), 'utf8'))
const run = (...args) => spawnSync(process.execPath, [join(dir, 'compare.mjs'), ...args],
  { encoding: 'utf8', timeout: 8000 })

function pair() {
  const single = template('single', 'bing')
  const multi = template('multi')
  for (const arm of [single, multi]) {
    arm.kind = 'synthetic'
    arm.recordedSpendZero = true
    for (const [index, row] of arm.rows.entries()) {
      Object.assign(row, {
        ms: index * 10 + (arm.mode === 'single' ? 100 : 120),
        outcome: 'ok', providers: arm.mode === 'single' ? ['bing'] : ['bing', 'ddg'],
        urls: [search[index].accept[0]]
      })
    }
  }
  return [single, multi]
}

test('fixed corpus: balanced languages, unique ids, original queries and HTTPS targets', () => {
  assert.equal(new Set(search.map(c => c.id)).size, 20)
  assert.equal(new Set(search.map(c => c.query)).size, 20)
  assert.equal(search.length, 20)
  assert.deepEqual(['zh', 'en', 'ja'].map(lang => search.filter(c => c.lang === lang).length), [7, 7, 6])
  for (const row of search) {
    assert.match(row.id, /^[a-z0-9-]+$/)
    assert.ok(row.query.trim() && row.accept.length)
    for (const url of row.accept) {
      const parsed = new URL(url)
      assert.equal(parsed.protocol, 'https:')
      assert.equal(parsed.username + parsed.password + parsed.search, '')
    }
  }
})

test('compare CLI: demo is explicitly synthetic and both templates begin unverified', () => {
  const demo = run('--demo')
  assert.equal(demo.status, 0, demo.stderr)
  const report = JSON.parse(demo.stdout)
  assert.equal(report.kind, 'synthetic')
  assert.equal(report.coverage.paired, 20)
  assert.equal(report.overall.gained.length, 7)
  assert.equal(report.overall.lost.length, 4)
  assert.equal(report.overall.netHitAt3Delta, 0.15)
  for (const args of [['single', 'bing'], ['multi']]) {
    const generated = run('--template', ...args)
    assert.equal(generated.status, 0, generated.stderr)
    assert.deepEqual(JSON.parse(generated.stdout), template(...args))
    assert.equal(JSON.parse(generated.stdout).recordedSpendZero, false)
  }
  for (const args of [['--template', 'single', 'unknown'], ['--template', 'multi', 'extra'], ['--demo', 'oops']]) {
    assert.equal(run(...args).status, 2)
  }
})

test('same queries in different order compare by id; distinct misses, empty and failed calls', () => {
  const [a, b] = pair()
  a.rows[0].urls = []
  a.rows[2].urls = ['https://example.org/not-accepted']
  Object.assign(b.rows[1], { outcome: 'timeout', ms: 5000, urls: [] })
  b.rows[3].urls.unshift('https://example.org/not-accepted')
  b.rows[3].urls.push('https://example.org/not-accepted?utm_campaign=one')
  b.rows.reverse()
  const report = compare(a, b)
  assert.deepEqual(report.overall.gained, [search[0].id, search[2].id])
  assert.deepEqual(report.overall.lost, [search[1].id])
  assert.equal(report.overall.single.emptyRate, 0.05)
  assert.equal(report.overall.multi.failureRate, 0.05)
  assert.equal(report.overall.multi.mrrAt3, 0.925)
  assert.equal(report.overall.multi.duplicateRate, 0.0476)
  assert.equal(report.overall.multi.attemptedEngineSlots, 40)
  assert.equal(report.byLanguage.zh.single.hits, 5)
  assert.equal(report.byLanguage.ja.single.hits, 6)
  assert.equal(report.overall.medianPairedDeltaMs, 20)
  assert.equal(report.overall.multi.latencyMs.p95, 310)
})

test('unpaired skips fail; matching skips lower coverage without changing denominators', () => {
  const [a, b] = pair()
  const skip = { ms: null, providers: [], outcome: 'skipped', urls: [] }
  Object.assign(a.rows[0], skip)
  assert.throws(() => compare(a, b), /skip the same/)
  Object.assign(b.rows[0], skip)
  const report = compare(a, b)
  assert.equal(report.coverage.paired, 19)
  assert.equal(report.overall.single.hitAt3, 0.95)
  assert.equal(report.overall.multi.hits, 19)
  assert.equal(report.overall.single.latencyMs.p50, 200)
  for (const arm of [a, b]) for (const row of arm.rows) Object.assign(row, skip)
  assert.equal(compare(a, b).recordGate.passed, false)
  assert.equal(compare(a, b).overall, undefined)
})

test('invalid comparisons cannot mix corpora, arm labels, changed queries or provenance', () => {
  for (const change of [
    b => { b.rows[0] = b.rows[1] }, b => { b.rows.pop() }, b => { b.rows[0].query += ' ' },
    b => { b.suiteSha256 = 'stale' }, b => { b.mode = 'single' }, b => { b.kind = 'observed' },
    b => { b.rows[2].ms = null }, b => { b.rows[7].providers.push('bing') },
    b => { b.rows[2].outcome = 'error' }, b => { b.rows[5].urls.push('not-a-url') },
    b => { b.rows[2].urls.push('https://user:secret@example.org/') }
  ]) {
    const [a, b] = pair()
    change(b)
    assert.throws(() => compare(a, b), /Invalid record/)
  }
})

test('billing or route mismatch withholds comparisons, including silent fallback and a missing baseline', () => {
  for (const change of [
    (a, b) => { b.recordedSpendZero = false }, a => { a.rows[0].providers.push('ddg') },
    a => { a.rows[3].providers = ['so360'] }, (a, b) => { b.rows[5].providers = ['bing'] },
    (a, b) => { b.rows[5].providers = ['ddg', 'mwmbl'] }, (a, b) => { b.rows[5].providers.push('paid') }
  ]) {
    const [a, b] = pair()
    change(a, b)
    const result = compare(a, b)
    assert.equal(result.recordGate.passed, false)
    assert.equal(result.overall, undefined)
  }
})

test('file CLI: success, failed gate, malformed row, BOM, and no raw URL or query leakage', t => {
  const tmp = mkdtempSync(join(dir, '.compare-'))
  t.after(() => rmSync(tmp, { force: true, recursive: true }))
  const [a, b] = pair()
  const first = join(tmp, 'a.local.json')
  const second = join(tmp, 'b.local.json')
  const invoke = () => {
    writeFileSync(first, '\uFEFF' + JSON.stringify(a))
    writeFileSync(second, JSON.stringify(b))
    const result = run(first, second)
    assert.doesNotMatch(result.stderr + result.stdout, /personal-marker|https?:\/\//)
    return result.status
  }
  a.rows[2].urls = ['https://example.org/personal-marker']
  assert.equal(invoke(), 0)
  b.recordedSpendZero = false
  assert.equal(invoke(), 1)
  a.rows[0].query = 'personal-marker'
  assert.equal(invoke(), 2)
})
