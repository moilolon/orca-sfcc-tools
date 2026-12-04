// Where the project site is built: a folder of the temporary directory, never inside the
// repository. Orca loads the plugin from its folder and counts and watches all of it, its
// node_modules included, so neither the docs toolchain (TypeDoc and the TypeScript it needs,
// pages/toolchain/) nor the site may land there. In the Pages workflow the temporary directory is
// $RUNNER_TEMP; elsewhere the system's. Shared by scripts/build-site.ts and scripts/check-site.ts.
import { tmpdir } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'

/** The repository's root folder. */
export const REPO_ROOT = resolve(import.meta.dirname, '..')

/** The folder everything the build writes goes under. */
export function docsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolve(env.RUNNER_TEMP || tmpdir()), 'orca-sfcc-tools-docs')
}

/** Where the toolchain of pages/toolchain/ is installed. */
export function toolchainDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(docsRoot(env), 'toolchain')
}

/** Where the site is written: the folder the Pages workflow uploads. */
export function siteDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(docsRoot(env), 'site')
}

/** Whether a folder is the repository or inside it. */
export function insideRepo(folder: string, root: string = REPO_ROOT): boolean {
  const path = relative(root, resolve(folder))
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}
