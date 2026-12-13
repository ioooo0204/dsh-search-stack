import { readFileSync } from 'node:fs'
import { validatePolicy } from '../../config/policy.mjs'

export const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))

export const policy = read(new URL('../../config/zero-cost-policy.json', import.meta.url))
validatePolicy(policy)
export const round = x => Number(x.toFixed(4))
export const states = ['ok', 'error', 'denied', 'timeout', 'rate-limited', 'skipped']

export function check(condition, where) {
  if (!condition) throw new Error('Invalid record: ' + where)
}

export function fields(obj, keys, where) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)), where)
}

export function urlKey(value) {
  check(typeof value === 'string' && /^https?:\/\/\S+$/i.test(value), 'expected a public http(s) result URL')
  let url
  try { url = new URL(value) } catch { check(false, 'malformed URL') }
  check(!url.username && !url.password, 'omit credentials')
  url.hash = ''
  for (const k of [...url.searchParams.keys()]) {
    if (/^(utm_.+|gclid|fbclid)$/i.test(k)) url.searchParams.delete(k)
  }
  url.searchParams.sort()
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.href.replace(/%[a-f0-9]{2}/gi, code => code.toUpperCase())
}
