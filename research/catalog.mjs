import { writeFile, readFile, rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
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
  ['go','https://go.dev/doc/effective_go'],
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
  ['wcag','https://www.w3.org/TR/WCAG22/'],
  ['arxiv','https://info.arxiv.org/help/api/index.html'],
  ['pandas','https://pandas.pydata.org/docs/user_guide/index.html'],
  ['numpy','https://numpy.org/doc/stable/user/index.html'],
  ['pytorch','https://docs.pytorch.org/docs/stable/index.html'],
  ['docker','https://docs.docker.com/manuals/'],
  ['docker','https://docs.docker.com/learn/content/'],
  ['docker','https://docs.docker.com/learn/paths/get-started-with-docker-containers/'],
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
// One public entry page per collection. Never fabricate child URLs or return an unverified seed.
export const collections=[
  ['raspberry pi','www.raspberrypi.com/documentation/','树莓派'],
  ['zephyr','docs.zephyrproject.org/latest/','zephyr rtos'],
  ['micropython','docs.micropython.org/en/latest/'],
  ['freertos','www.freertos.org/Documentation/00-Overview'],
  ['platformio','docs.platformio.org/en/latest/'],
  ['lvgl','docs.lvgl.io/master/'],
  ['esp-idf','docs.espressif.com/projects/esp-idf/en/latest/esp32/'],
  ['w3c','www.w3.org/TR/','world wide web consortium'],
  ['unicode','www.unicode.org/','统一码'],
  ['unicode','www.unicode.org/reports/',null,true],
  ['nist','www.nist.gov/'],
  ['bipm','www.bipm.org/en/','国际计量局'],
  ['bipm','www.bipm.org/en/measurement-units/si-base-units',null,true],
  ['ietf','www.ietf.org/'],
  ['icann','www.icann.org/'],
  ['nasa','science.nasa.gov/','美国宇航局'],
  ['esa space','www.esa.int/','欧洲航天局'],
  ['noaa','www.noaa.gov/','美国国家海洋和大气管理局'],
  ['noaa','www.ncei.noaa.gov/','ncei'],
  ['usgs','www.usgs.gov/','美国地质调查局'],
  ['world bank','data.worldbank.org/','世界银行'],
  ['oecd','www.oecd.org/en/','经合组织'],
  ['eurostat','ec.europa.eu/eurostat/'],
  ['unesco','www.unesco.org/en','联合国教科文组织'],
  ['unicef','www.unicef.org/','联合国儿童基金会'],
  ['world health organization','www.who.int/','世界卫生组织'],
  ['british museum','www.britishmuseum.org/','大英博物馆'],
  ['smithsonian','www.si.edu/','史密森尼'],
  ['metropolitan museum','www.metmuseum.org/','大都会艺术博物馆'],
  ['louvre','www.louvre.fr/en','卢浮宫'],
  ['library of congress','www.loc.gov/','美国国会图书馆'],
  ['project gutenberg','www.gutenberg.org/','古腾堡计划'],
  ['openstreetmap','wiki.openstreetmap.org/wiki/Main_Page'],
  ['ncbi','www.ncbi.nlm.nih.gov/'],
  ['cern','home.cern/','欧洲核子研究中心'],
  ['embl','www.embl.org/'],
  ['中国气象局','www.cma.gov.cn/'],
  ['中国科学院','www.cas.cn/','中科院'],
  ['国家统计局','www.stats.gov.cn/'],
  ['国家航天局','www.cnsa.gov.cn/','cnsa'],
  ['中国载人航天工程','www.cmse.gov.cn/'],
  ['中国国家博物馆','www.chnmuseum.cn/'],
  ['故宫博物院','www.dpm.org.cn/'],
  ['国家图书馆','www.nlc.cn/'],
  ['中国政府网','www.gov.cn/','国务院'],
  ['中国人民银行','www.pbc.gov.cn/'],
  ['国家知识产权局','www.cnipa.gov.cn/'],
  ['国家标准委','www.sac.gov.cn/'],
  ['中国教育部','www.moe.gov.cn/','教育部'],
  ['日本気象庁','www.jma.go.jp/jma/index.html','気象庁'],
  ['国立国会図書館','www.ndl.go.jp/'],
  ['東京国立博物館','www.tnm.jp/'],
  ['jaxa','www.jaxa.jp/','宇宙航空研究開発機構'],
  ['jr東日本','www.jreast.co.jp/suica/','东日本旅客铁道']
]
export const seeds = books.flatMap(([topic, pattern, langs = ['en']]) => langs.map(code => ({
  topic, lang: /^(ja|zh)/.test(code) ? code.slice(0,2) : 'en',
  url: pattern.replace('{lang}',code).replace('io//','io/')
}))).concat(collections.map(([topic,path,,supplement])=>({topic,url:'https://'+path,...(supplement?{supplement:true}:{}),
  lang:path.includes('.jp/')?'ja':path.includes('.cn/')?'zh':'en',collection:true})))

// The collection index is for durable sections. Dated pages belong to live search.
export function durable(row){
  if(!row.collection)return row
  if(row.url===row.index){
    const title=row.supplement||row.title.toLowerCase().includes(row.topic)?row.title:row.topic
    return {...row,title}
  }
  const path=new URL(row.url).pathname
  if(/\/(?:[t_]?20\d\d[-/]?(?:0[1-9]|1[0-2])|20\d\d\/\d{1,2}\/)|\/(?:news|press|events?|blogs?|stories|articles?|releases)\/[^/]+\/?$/i.test(path))return null
  if(row.title.length>95||/^(?:登录|注册|了解更多|更多|more|read more|learn more|click here|next|previous|首页|home|en|cn)$/i.test(row.title))return null
  return row
}

export function links(seed, $, base) {
  const pages = new Map()
  const heading = (seed.collection?$('title').first().text().trim():'')||$('h1').first().text().trim() || $('title').text().trim()
  if(seed.collection && (!heading || /验证码|访问受限|安全检查|robot check|page not found|not available|^404/i.test(heading)))return []
  if (heading) pages.set(base, { ...seed, url: base, title: heading.slice(0,120), terms: '' })
  if(!seed.collection&&heading){
    const sections=$('main h2,main h3,main h4,article h2,article h3,article h4,section h3,section h4')
      .slice(0,240).toArray().map(el=>$(el).text().replace(/\s+/g,' ').trim().slice(0,110))
      .filter(s=>s.length>=3)
    if(sections.length)pages.get(base).sections=[...new Set(sections)]
  }
  $('a[href]').each((_, el) => {
    const title = $(el).text().replace(/\s+/g,' ').trim().slice(0,120)
    if (title.length < 2) return
    try {
      const u = new URL($(el).attr('href'), base)
      if(seed.collection && (/\.(?:png|svg|jpe?g|zip|exe|mp4|css|js)$/i.test(u.pathname) ||
        /\/(?:login|logout|sign-?in|register|account|privacy|cookies?)(?:[./]|$)/i.test(u.pathname)))return
      if (u.origin !== new URL(base).origin || u.username || u.password || u.search ||
        !seed.collection && !/\/(docs?|book|guide|learn|api|tutorial|Understanding|dotnet|manuals|linux|stable|help|latest|onlinedocs|en|library|learn)\b/i.test(u.pathname) &&
        !/\.html?$/.test(u.pathname) && !u.pathname.startsWith('/ref/') && seed.topic !== 'javascript') return
      u.hash = ''
      if (u.href === base || u.href.length > 450) return
      const entry = pages.get(u.href) ?? { ...seed, url: u.href, title:title.replace(/^[-–•]\s+/,''), terms: '' }
      if (entry.title !== title && entry.terms.length < 1500) entry.terms += ' ' + title
      pages.set(u.href,entry)
    } catch {}
  })
  return [...pages.values()].filter(r=>!seed.collection||durable({...r,index:base})).slice(0,seed.collection?240:2500)
}
// Manually checked public links from https://www.sqlite.org/docs.html and its
// reference pages. These describe destinations only, never downloaded bodies.
const sqliteIndex='https://www.sqlite.org/docs.html'
const sqliteLinks=[
  ['cli','Command line shell','sqlite3 命令行 交互终端'],
  ['datatype3','Column data types and affinity','数据类型 类型亲和性'],
  ['foreignkeys','Foreign keys and constraints','外键 约束 参照完整性'],
  ['queryplanner','Query planning and indexes','查询规划 索引 排序'],
  ['queryplanner-ng','Next-generation query planner','新一代查询规划器 NGQP'],
  ['optoverview','SQL optimizer techniques','优化器 查询优化'],
  ['partialindex','Partial indexes','部分索引 条件索引'],
  ['json1','JSON operators and functions','JSON 数据处理'],
  ['lang_datefunc','Date and time expressions','日期 时间函数'],
  ['fts5','Full text search with FTS5','全文检索 分词'],
  ['inmemorydb','In-memory databases','内存数据库'],
  ['wal','Write-ahead logging (WAL)','预写日志 检查点 checkpoint'],
  ['threadsafe','Thread safety modes','多线程 线程安全'],
  ['isolation','Transaction isolation','事务隔离 并发'],
  ['backup','Online backup interface','在线备份'],
  ['fileformat2','Database file layout','文件格式 页结构'],
  ['limits','Resource limits','容量限制'],
  ['rescode','Error and result codes','错误码 返回值']
]

export function withReferenceLinks(items){
  if(items.some(r=>r.topic==='sqlite'&&!r.linkOnly&&r.index===sqliteIndex))return items
  const seen=new Set(items.filter(r=>r.topic==='sqlite').map(r=>new URL(r.url).pathname))
  const links=sqliteLinks.filter(([slug])=>!seen.has('/'+slug+'.html')).map(([slug,title,terms])=>({
    topic:'sqlite',index:sqliteIndex,url:new URL(slug+'.html',sqliteIndex).href,lang:'en',
    title,terms,linkOnly:true
  }))
  return items.concat(links)
}

export async function build(output, load, get = request,selected) {
  let previous = []
  try { previous = JSON.parse(await readFile(output,'utf8')).items } catch (e) { if (e.code !== 'ENOENT') throw e }
  const groups = Map.groupBy(seeds.filter(s => (!selected||selected.has(s.topic))&&
    (!previous.some(r => r.index === s.url&&!r.linkOnly) || process.argv.includes('--refresh'))), s => new URL(s.url).hostname)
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
          console.log(seed.topic, seed.lang, e.status ?? e.phase ?? 'unavailable')
          if ([429,403,401].includes(e.status)||e.wait>0||['connect','tls','dns'].includes(e.phase)) break
        }
        if (group.length > 1) await new Promise(done => setTimeout(done,1100))
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  if (!records.size && !previous.length) throw Error('No indexes refreshed')
  const merged = seeds.flatMap(s => records.get(s.url) ?? previous.filter(row => row.index === s.url)).map(durable).filter(Boolean)
  const items=(!selected||selected.has('sqlite'))?withReferenceLinks(merged):merged
  const tmp=output+'.'+randomUUID()+'.tmp'
  await writeFile(tmp, JSON.stringify({ builtAt: new Date().toISOString(), items }),{flag:'wx'})
  await rename(tmp,output)
  console.log('catalog entries', items.length)
}
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { load } = await dependencies(process.argv[3])('cheerio')
  const topics=process.argv.slice(4).find(arg=>arg.startsWith('--topics='))?.slice(9)
  await build(process.argv[2] ?? 'catalog.local.json', load,request,topics?new Set(topics.split(',')):null)
}
