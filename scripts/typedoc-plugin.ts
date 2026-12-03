// A local TypeDoc plugin, named in typedoc.json: it gives each module of the reference its name,
// its one-line summary and its group. The modules open with a `//` block, not a `/** @module */`
// comment, so TypeDoc finds no comment of its own for them; the summary is the first sentence of
// that block, and the group follows the module's folder (scripts/docs-summary.ts). A module that
// opens with no `//` block is named in a warning and listed with no summary.
import { relative, resolve } from 'node:path'
import { Comment, CommentTag, Converter, ReflectionKind } from 'typedoc'
import type { Application, Context, DeclarationReflection } from 'typedoc'
import { groupOf, moduleName, moduleSummary } from './docs-summary.ts'

const SOURCE_ROOT = resolve('src')

export function load(app: Application): void {
  app.converter.on(
    Converter.EVENT_CREATE_DECLARATION,
    (context: Context, reflection: DeclarationReflection) => {
      if (!reflection.kindOf(ReflectionKind.Module)) return
      const file = context.getSymbolFromReflection(reflection)?.declarations?.[0]?.getSourceFile()
      if (!file) return
      const path = relative(SOURCE_ROOT, file.fileName).replace(/\\/g, '/')
      if (path.startsWith('..')) return
      reflection.name = moduleName(path)
      const summary = moduleSummary(file.text)
      if (summary === null) app.logger.warn(`${path} opens with no // header: listed with no summary`)
      const group = groupOf(path)
      const tags = group === null ? [] : [new CommentTag('@group', [{ kind: 'text', text: group }])]
      const kept = reflection.comment
      reflection.comment = new Comment(
        summary === null ? (kept?.summary ?? []) : [{ kind: 'text', text: summary }],
        [...(kept?.blockTags.filter((tag) => tag.tag !== '@group') ?? []), ...tags],
        kept?.modifierTags
      )
    }
  )
}
