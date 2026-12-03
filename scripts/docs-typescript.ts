// Lets TypeDoc run beside the TypeScript of this repo. The repo's `typescript` is 7, the native
// compiler, which has no JavaScript compiler API; TypeDoc needs that API and supports TypeScript up
// to 6.0. So the TypeScript TypeDoc reads is a second dev dependency under an alias,
// `typedoc-typescript` (package.json), and this hook sends TypeDoc's own `typescript` imports to
// it. Loaded with `node --import ./scripts/docs-typescript.ts node_modules/typedoc/bin/typedoc`;
// nothing else resolves differently.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromTypedoc = /[/\\]node_modules[/\\]typedoc[/\\]/.test(context.parentURL ?? '')
    if (fromTypedoc && (specifier === 'typescript' || specifier.startsWith('typescript/'))) {
      return nextResolve(specifier.replace(/^typescript/, 'typedoc-typescript'), context)
    }
    return nextResolve(specifier, context)
  }
})
