// The one rule of a git ref the plugin hands to git: the engine's `git.ts` refuses any other
// before git starts, and the setup view refuses it as a metadata ref (src/core/settings.ts). No
// imports, so the worker, the panel and the engine's pure code may all load it.

/** Letters, digits, `/ . _ -`, at most 200 characters. */
export const REF_PATTERN = /^[A-Za-z0-9/._-]{1,200}$/

/** Whether a ref may be handed to git: see `REF_PATTERN`, and no leading `-` or `/`, no trailing `/`, no `..`, no `@{`. */
export function validRef(ref: string): boolean {
  return REF_PATTERN.test(ref) && !ref.startsWith('-') && !ref.includes('..') && !ref.includes('@{') && !ref.startsWith('/') && !ref.endsWith('/')
}
