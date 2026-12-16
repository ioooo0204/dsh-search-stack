import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP, BlockList } from 'node:net'

const reserved = new BlockList()
for (const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip, bits] = range.split('/')
  reserved.addSubnet(ip, Number(bits))
}
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
for (const [ip, bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])
  reserved.addSubnet(ip, bits, 'ipv6')

export function publicIP(ip) {
  return isIP(ip) === 4 ? !reserved.check(ip) :
    isIP(ip) === 6 && global6.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6')
}
export function cleanUrl(input) {
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password ||
    url.href.length > 4096 || !url.hostname.includes('.') || /(?:^|\.)(localhost|internal|local)\.?$/i.test(url.hostname) ||
    (isIP(url.hostname) && !publicIP(url.hostname))) throw Error('blocked URL')
  url.hash = ''
  return url
}

// Resolve once per hop. Pin the connection to the checked address, retaining TLS SNI.
export async function request(input, signal, limit = 3_000_000, hops = 3) {
  const url = cleanUrl(input)
  signal.throwIfAborted()
  const ips = await lookup(url.hostname, { all: true, order: 'ipv4first' })
  if (!ips.length || ips.some(ip => !publicIP(ip.address))) throw Error('blocked address')
  signal.throwIfAborted()
  const res = await new Promise((resolve, reject) => {
    const { address, family } = ips[0]
    const transport = url.protocol === 'https:' ? https : http
    transport.get(url, { signal, agent: false, family, autoSelectFamily: false,
      lookup: (_host, _opts, cb) => cb(null, address, family),
      headers: { 'user-agent': 'DSH-Local-Research/1.0', accept: '*/*', 'accept-encoding': 'identity' }
    }, resolve).on('error', reject)
  })
  const status = res.statusCode
  const type = res.headers['content-type'] ?? ''
  if ([301,302,303,307,308].includes(status)) {
    res.destroy()
    const next = new URL(res.headers.location ?? '', url)
    if (!hops || next.origin !== url.origin || !res.headers.location)
      throw Object.assign(Error('blocked redirect'), { status:403 })
    return request(next, signal, limit, hops - 1)
  }
  if (status !== 200) {
    res.destroy()
    const retry = res.headers['retry-after']
    const wait = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
    throw Object.assign(Error('HTTP ' + status), { status, wait: Number.isFinite(wait) ? wait : 0 })
  }
  if (Number(res.headers['content-length']) > limit) { res.destroy(); throw Error('too large') }
  const chunks = []
  let n = 0
  for await (const chunk of res) {
    n += chunk.length
    if (n > limit) throw Error('too large')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  const text = () => new TextDecoder(type.match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8').decode(bytes)
  if (/html/i.test(type) && /<title[^>]*>[^<]*(?:captcha|just a moment|access denied|安全验证|验证中心|sign in|人机验证)/i.test(text().slice(0, 32768)))
    throw Object.assign(Error('challenge'), { status: 403 })
  return { bytes, type, url: url.href, text }
}
