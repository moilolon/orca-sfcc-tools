// Builds the project site, outside the repository (scripts/docs-paths.ts): the home page of
// pages/ at its root and the API reference TypeDoc makes of src/ under reference/. `npm run docs`;
// the Pages workflow (.github/workflows/pages.yml) runs it, then scripts/check-site.ts, and
// uploads the folder it prints.
//
// TypeDoc and the TypeScript it reads (6: the repo's TypeScript 7 has no compiler API) are the
// package of pages/toolchain/, installed with `npm ci` into the toolchain folder of the temporary
// directory and again only when its lockfile changes. Nothing is written inside the repository:
// Orca loads the plugin from its folder and counts all of it, node_modules included.
//
// Every source link of the reference points at the commit built: GITHUB_SHA in the workflow,
// else the checkout's HEAD. TypeDoc is given it with git off (pages/typedoc.json), so a worktree,
// whose `.git` is a file TypeDoc's own discovery skips, links the same way a clone does.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { insideRepo, REPO_ROOT, siteDir, toolchainDir } from './docs-paths.ts'

/** The home page's files, copied as they are: `[from, to]`, relative to the root and to the site. */
const HOME_FILES: [string, string][] = [
  ['pages/index.html', 'index.html'],
  ['pages/style.css', 'style.css'],
  ['assets/icon.png', 'icon.png']
]

const TOOLCHAIN_FILES = ['package.json', 'package-lock.json']

function fail(message: string): never {
  console.error(`build-site: ${message}`)
  process.exit(1)
}

function commit(): string {
  const fromWorkflow = process.env.GITHUB_SHA ?? ''
  const sha = fromWorkflow || spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout?.trim()
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) fail('no commit to link the sources to')
  return sha
}

/** Runs npm with the arguments given, in a folder: the npm that runs this script when there is one. */
function npm(args: string[], cwd: string): number {
  const cli = process.env.npm_execpath
  const result = cli && /\.c?js$/.test(cli)
    ? spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  return result.status ?? 1
}

/** Installs pages/toolchain/ into the toolchain folder, unless the same lockfile is installed. */
function installToolchain(folder: string): void {
  const source = join(REPO_ROOT, 'pages', 'toolchain')
  const same = TOOLCHAIN_FILES.every((name) => {
    const installed = join(folder, name)
    return existsSync(installed) && readFileSync(installed, 'utf8') === readFileSync(join(source, name), 'utf8')
  })
  if (same && existsSync(join(folder, 'node_modules', 'typedoc', 'package.json'))) return
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  for (const name of TOOLCHAIN_FILES) copyFileSync(join(source, name), join(folder, name))
  console.log(`build-site: installing the docs toolchain into ${folder}`)
  if (npm(['ci', '--ignore-scripts', '--no-audit', '--no-fund'], folder) !== 0) fail('npm ci of the docs toolchain failed')
}

const toolchain = toolchainDir()
const site = siteDir()
for (const folder of [toolchain, site]) {
  if (insideRepo(folder)) fail(`${folder} is inside the repository: the build writes only outside it`)
}

installToolchain(toolchain)
rmSync(site, { recursive: true, force: true })
mkdirSync(site, { recursive: true })

const reference = spawnSync(
  process.execPath,
  [
    '--import',
    pathToFileURL(join(REPO_ROOT, 'pages', 'typedoc-resolve.ts')).href,
    join(toolchain, 'node_modules', 'typedoc', 'bin', 'typedoc'),
    '--options',
    join(REPO_ROOT, 'pages', 'typedoc.json'),
    '--out',
    join(site, 'reference'),
    '--gitRevision',
    commit()
  ],
  { cwd: REPO_ROOT, stdio: 'inherit', env: { ...process.env, DOCS_TOOLCHAIN: toolchain } }
)
if (reference.status !== 0) process.exit(reference.status ?? 1)

for (const [from, to] of HOME_FILES) copyFileSync(join(REPO_ROOT, from), join(site, to))
console.log(`build-site: the site is in ${site}`)
