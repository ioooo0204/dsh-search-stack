import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

// The CLI can reuse dependencies of an explicitly selected trusted installation.
export function dependencies(profile) {
  const req = createRequire(profile ? resolve(profile, 'package.json') : import.meta.url)
  return name => import(pathToFileURL(req.resolve(name)).href)
}
