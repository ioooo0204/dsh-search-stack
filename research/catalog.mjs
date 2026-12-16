import { writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { request } from './network.mjs'
import { dependencies } from './deps.mjs'

// Public documentation tables of contents only. Never crawl child pages or send user text.
export const books = [
  ['python', 'https://docs.python.org/{lang}/3/tutorial/index.html', ['zh-cn','ja','en']],
  ['kubernetes', 'https://kubernetes.io/{lang}/docs/concepts/', ['zh','ja','']],
  ['git', 'https://git-scm.com/book/{lang}/v2', ['zh','ja','en']],
  ['rust', 'https://doc.rust-lang.org/book/'],
  ['rust', 'https://doc.rust-lang.org/book/toc.html'],
  ['rust', 'https://doc.rust-lang.org/stable/book/toc.html'],
  ['postgresql','https://www.postgresql.org/docs/current/bookindex.html'],
  ['postgresql','https://www.postgresql.org/docs/current/performance-tips.html'],
  ['go','https://go.dev/ref/spec'],
  ['sqlite','https://sqlite.org/doclist.html'],
  ['sqlite','https://sqlite.org/index.html'],
  ['javascript','https://javascript.info/'],
  ['rust','https://doc.rust-lang.org/reference/'],
  ['python','https://docs.python.org/{lang}/3/library/index.html',['zh-cn','ja','en']],
  ['sqlite','https://www.sqlite.org/docs.html'],
  ['postgresql','https://www.postgresql.org/docs/current/'],
  ['node.js','https://nodejs.org/api/'],
  ['typescript','https://www.typescriptlang.org/docs/handbook/intro.html'],
  ['go','https://go.dev/doc/'],
  ['go','https://golang.google.cn/doc/'],
  ['go','https://golang.google.cn/ref/spec'],
  ['mysql','https://dev.mysql.com/doc/refman/8.4/en/'],
  ['mongodb','https://www.mongodb.com/docs/manual/'],
  ['python','https://docs.python.org/3/reference/index.html'],
  ['python','https://docs.python.org/3/howto/index.html'],
  ['python','https://docs.python.org/zh-cn/3/reference/index.html',['zh']],
  ['python','https://docs.python.org/ja/3/reference/index.html',['ja']],
  ['spring','https://docs.spring.io/spring-framework/reference/'],
  ['android','https://developer.android.com/guide'],
  ['opencv','https://docs.opencv.org/4.x/tutorials.html'],
  ['pytorch','https://docs.pytorch.org/tutorials/'],
  ['scipy','https://docs.scipy.org/doc/scipy/reference/'],
  ['matplotlib','https://matplotlib.org/stable/gallery/index.html'],
  ['pandas','https://pandas.pydata.org/docs/reference/index.html'],
  ['numpy','https://numpy.org/doc/stable/reference/index.html'],
  ['sklearn','https://scikit-learn.org/stable/user_guide.html'],
  ['transformers','https://huggingface.co/docs/transformers/index'],
  ['huggingface','https://huggingface.co/docs/hub/index'],
  ['jupyter','https://docs.jupyter.org/en/latest/'],
  ['nginx','https://nginx.org/en/docs/http/ngx_http_core_module.html'],
  ['linux','https://docs.kernel.org/admin-guide/index.html'],
  ['vscode','https://code.visualstudio.com/docs'],
  ['github','https://docs.github.com/en'],
  ['github','https://docs.github.com/zh',['zh']],
  ['npm','https://docs.npmjs.com/'],
  ['vite','https://vite.dev/guide/'],
  ['svelte','https://svelte.dev/docs/svelte/overview'],
  ['angular','https://angular.dev/overview'],
  ['flutter','https://docs.flutter.dev/'],
  ['kotlin','https://kotlinlang.org/docs/home.html'],
  ['php','https://www.php.net/manual/zh/index.php',['zh']],
  ['php','https://www.php.net/manual/en/index.php'],
  ['ruby','https://docs.ruby-lang.org/en/master/'],
  ['bash','https://www.gnu.org/software/bash/manual/'],
  ['latex','https://www.overleaf.com/learn'],
  ['blender','https://docs.blender.org/manual/en/latest/'],
  ['blender','https://docs.blender.org/manual/zh-hans/latest/',['zh']],
  ['kicad','https://docs.kicad.org/'],
  ['arduino','https://docs.arduino.cc/language-reference/'],
  ['esp32','https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32/',['zh']],
  ['qt','https://doc.qt.io/qt-6/index.html'],
  ['vue','https://{lang}vuejs.org/guide/introduction.html',['zh.','ja.','']],
  ['mdn','https://developer.mozilla.org/{lang}/docs/Web/HTTP/Guides',['zh-CN','ja','en-US']],
  ['mdn','https://developer.mozilla.org/{lang}/docs/Web/CSS/Guides',['zh-CN','ja','en-US']],
  ['mdn','https://developer.mozilla.org/{lang}/docs/Web/JavaScript/Reference/Global_Objects/Promise',['zh-CN','ja','en-US']],
  ['c#','https://learn.microsoft.com/{lang}/dotnet/csharp/asynchronous-programming/',['zh-cn','ja-jp','en-us']],
  ['wcag','https://www.w3.org/WAI/WCAG22/Understanding/'],
  ['arxiv','https://info.arxiv.org/help/api/index.html'],
  ['pandas','https://pandas.pydata.org/docs/user_guide/index.html'],
  ['numpy','https://numpy.org/doc/stable/user/index.html'],
  ['pytorch','https://docs.pytorch.org/docs/stable/index.html'],
  ['docker','https://docs.docker.com/manuals/'],
  ['react','https://react.dev/learn'],
  ['redis','https://redis.io/docs/latest/'],
  ['linux','https://docs.kernel.org/'],
  ['nginx','https://nginx.org/en/docs/'],
  ['java','https://dev.java/learn/'],
  ['django','https://docs.djangoproject.com/en/stable/'],
  ['fastapi','https://fastapi.tiangolo.com/'],
  ['curl','https://curl.se/docs/'],
  ['gcc','https://gcc.gnu.org/onlinedocs/'],
  ['cmake','https://cmake.org/cmake/help/latest/']
]
export const seeds = books.flatMap(([topic, pattern, langs = ['en']]) => langs.map(code => ({
  topic, lang: /^(ja|zh)/.test(code) ? code.slice(0,2) : 'en',
  url: pattern.replace('{lang}',code).replace('io//','io/')
})))

export function links(seed, $, base) {
  const pages = new Map()
  const heading = $('h1').first().text().trim() || $('title').text().trim()
  if (heading) pages.set(base, { ...seed, url: base, title: heading.slice(0,120), terms: '' })
  $('a[href]').each((_, el) => {
    const title = $(el).text().replace(/\s+/g,' ').trim().slice(0,120)
    if (title.length < 2) return
    try {
      const u = new URL($(el).attr('href'), base)
      if (u.origin !== new URL(base).origin || u.username || u.password || u.search ||
        !/\/(docs?|book|guide|learn|api|tutorial|Understanding|dotnet|manuals|linux|stable|help|latest|onlinedocs|en|library|learn)\b/i.test(u.pathname) &&
        !/\.html?$/.test(u.pathname) && !u.pathname.startsWith('/ref/') && seed.topic !== 'javascript') return
      u.hash = ''
      if (u.href === base || u.href.length > 450) return
      const entry = pages.get(u.href) ?? { ...seed, url: u.href, title, terms: '' }
      if (entry.title !== title && entry.terms.length < 1500) entry.terms += ' ' + title
      pages.set(u.href,entry)
    } catch {}
  })
  return [...pages.values()].slice(0,2500)
}
export async function build(output, load, get = request) {
  let previous = []
  try { previous = JSON.parse(await readFile(output,'utf8')).items } catch (e) { if (e.code !== 'ENOENT') throw e }
  const groups = Map.groupBy(seeds.filter(s => !previous.some(r => r.index === s.url) ||
    process.argv.includes('--refresh')), s => new URL(s.url).hostname)
  const queue = [...groups.values()]
  const records = new Map()
  async function worker() {
    while (queue.length) {
      const group = queue.shift()
      for (const seed of group) {
        try {
          const page = await get(seed.url, AbortSignal.timeout(10000), 6_000_000)
          const rows = links(seed, load(page.text()), page.url)
          console.log(seed.topic, seed.lang, rows.length)
        if (rows.length >= Math.max(1,previous.filter(r=>r.index===seed.url).length*0.65))
          records.set(seed.url, rows.map(r => ({ ...r, index: seed.url })))
        } catch (e) {
          console.log(seed.topic, seed.lang, e.status ?? 'unavailable')
          if (e.status === 429 || e.status === 403 || e.status === 401) break
        }
        if (group.length > 1) await new Promise(done => setTimeout(done,1100))
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  if (!records.size && !previous.length) throw Error('No indexes refreshed')
  const items = seeds.flatMap(s => records.get(s.url) ?? previous.filter(row => row.index === s.url))
  await writeFile(output, JSON.stringify({ builtAt: new Date().toISOString(), items }))
  console.log('catalog entries', items.length)
}
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { load } = await dependencies(process.argv[3])('cheerio')
  await build(process.argv[2] ?? 'catalog.local.json', load)
}
