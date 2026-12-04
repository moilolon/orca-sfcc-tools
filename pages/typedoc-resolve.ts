// Lets the local TypeDoc plugin (pages/typedoc-plugin.ts) import `typedoc`. TypeDoc is installed
// outside the repository (scripts/docs-paths.ts), so Node, looking up from pages/, would not find
// it: this hook resolves `typedoc` from the folder DOCS_TOOLCHAIN names, the one TypeDoc itself
// runs from. Loaded by scripts/build-site.ts with `node --import`; nothing else resolves
// differently.
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const toolchain = process.env.DOCS_TOOLCHAIN
if (!toolchain) throw new Error('typedoc-resolve: DOCS_TOOLCHAIN is not set')
const from = pathToFileURL(join(toolchain, 'package.json')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typedoc' || specifier.startsWith('typedoc/')) {
      return nextResolve(specifier, { ...context, parentURL: from })
    }
    return nextResolve(specifier, context)
  }
})
