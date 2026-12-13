import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectMarkdown } from './check-docs.mjs'

function fixture(t, markdown) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-doc-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'docs'))
  const entry = join(root, 'README.md')
  writeFileSync(entry, markdown)
  writeFileSync(join(root, 'docs', 'a file.md'), '# 验收 & 配置\n\n# Common\n# Common\n')
  return inspectMarkdown(root, [entry])
}

test('checks encoded paths, non-Latin anchors and duplicate headings', t => {
  const result = fixture(t, '# Local\n[loc](#local)\n[a](docs/a%20file.md#验收--配置)\n[b](<docs/a file.md#common-1>)\n')
  assert.deepEqual(result, { checked: 3, errors: [] })
})

test('external URLs, comments, inline code and fences do not cause file reads', t => {
  const result = fixture(t, [
    '[web](https://example.com)', '<!-- [bad](fake.md) -->', '`[bad](fake.md)`',
    '```powershell', '[bad](fake.md)', '```', '~~~~', '[bad](fake.md)', '~~~~', ''
  ].join('\n'))
  assert.deepEqual(result, { checked: 0, errors: [] })
})

test('flags missing targets, anchors, malformed escape and parent escapes', t => {
  const result = fixture(t, '[a](missing.md)\n[b](docs/a%20file.md#nope)\n[c](broken%ZZ)\n[d](%2e%2e/example.md)\n')
  assert.equal(result.checked, 4)
  assert.deepEqual(result.errors.map(line => line.match(/\(([^()]*)\)$/)[1]), [
    'missing target', 'missing heading anchor', 'unreadable target or invalid URL encoding', 'leaves repository'
  ])
})
