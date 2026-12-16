import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const docsDirs = ['docs', 'config', 'mcp', 'patches', 'verify', 'tools', 'research']
const ignored = new Set(['node_modules', 'config-snapshots'])

function publicContent(markdown) {
  let fence
  return markdown.split(/\r?\n/).map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
      }
      return ''
    }
    if (marker) { fence = marker[1]; return '' }
    return line
  }).join('\n').replace(/<!--[^]*?-->/g, '')
}

// Repository docs use Markdown headings and simple relative inline link targets.
// Inline code is retained in headings, but omitted when discovering links.
function headingIds(markdown) {
  const ids = new Set()
  for (const match of publicContent(markdown).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*$/gm)) {
    const title = match[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>/g, '')
      .toLowerCase()
      .trim()
    const slug = title.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
    let candidate = slug
    for (let n = 1; ids.has(candidate); n++) candidate = slug + '-' + n
    ids.add(candidate)
  }
  for (const match of publicContent(markdown).matchAll(/<(?:a|span)\s+(?:id|name)=["']([^"']+)["']/g)) ids.add(match[1])
  return ids
}

function inside(root, target) {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export function inspectMarkdown(root, files) {
  root = realpathSync(root)
  let checked = 0
  const errors = []
  const headings = new Map()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const content = publicContent(text).replace(/(`+)[^`\n]*\1/g, '')
    const links = /\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\s*\)/g
    for (const match of content.matchAll(links)) {
      const href = match[1] ?? match[2]
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue
      const error = message => errors.push(`${relative(root, file)}: ${href} (${message})`)
      checked++
      try {
        const [encodedPath, fragment] = href.split('#', 2)
        const local = decodeURIComponent(encodedPath)
        const anchor = fragment && decodeURIComponent(fragment)
        if (isAbsolute(local) || /^[a-z]:/i.test(local)) { error('expected a repository-relative path'); continue }
        const logical = local ? resolve(dirname(file), local) : file
        if (!inside(root, logical)) { error('leaves repository'); continue }
        if (!existsSync(logical)) { error('missing target'); continue }
        const target = realpathSync(logical)
        if (!inside(root, target)) { error('link resolves outside repository'); continue }
        if (anchor && extname(target).toLowerCase() === '.md') {
          if (!headings.has(target)) headings.set(target, headingIds(readFileSync(target, 'utf8')))
          if (!headings.get(target).has(anchor)) error('missing heading anchor')
        }
      } catch { error('unreadable target or invalid URL encoding') }
    }
  }
  return { checked, errors }
}

function gather(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.') || ignored.has(entry.name)) return []
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) return gather(full)
    if (entry.isFile() && /\.md$/i.test(entry.name) && !/\.local\.md$/i.test(entry.name)) return [full]
    return []
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = ['README.md', 'PROJECT-RECORD.md'].map(file => resolve(repo, file))
  for (const name of docsDirs) {
    const dir = resolve(repo, name)
    if (existsSync(dir) && lstatSync(dir).isDirectory()) files.push(...gather(dir))
  }
  const { checked, errors } = inspectMarkdown(repo, files)
  for (const error of errors) console.error(error)
  console.log(`Markdown: ${files.length} files, ${checked} relative links, ${errors.length} issue(s).`)
  if (errors.length) process.exitCode = 1
}
