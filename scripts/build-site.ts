// Builds the project site into site/ (ignored by git): the home page of pages/ at its root and the
// API reference of typedoc.json under site/reference/. `npm run docs`; the Pages workflow
// (.github/workflows/pages.yml) runs it, then scripts/check-site.ts.
//
// Every source link of the reference points at the commit built: GITHUB_SHA in the workflow,
// else the checkout's HEAD. TypeDoc is given it, with git off (typedoc.json), so a worktree, whose
// `.git` is a file TypeDoc's own discovery skips, links the same way a clone does.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = join(ROOT, 'site')

/** The home page's files, copied as they are: `[from, to]`, relative to the root and to site/. */
const HOME_FILES: [string, string][] = [
  ['pages/index.html', 'index.html'],
  ['pages/style.css', 'style.css'],
  ['assets/icon.png', 'icon.png']
]

function commit(): string {
  const fromWorkflow = process.env.GITHUB_SHA ?? ''
  const sha = fromWorkflow || spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim()
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('build-site: no commit to link the sources to')
  return sha
}

const reference = spawnSync(
  process.execPath,
  ['--import', './scripts/docs-typescript.ts', 'node_modules/typedoc/bin/typedoc', '--gitRevision', commit()],
  { cwd: ROOT, stdio: 'inherit' }
)
if (reference.status !== 0) process.exit(reference.status ?? 1)

mkdirSync(OUT, { recursive: true })
for (const [from, to] of HOME_FILES) copyFileSync(join(ROOT, from), join(OUT, to))
console.log('build-site: the home page and the reference are in site/')
