// A local TypeDoc plugin, named in pages/typedoc.json. It gives each module of the reference its
// name, its one-line summary and its group: the modules open with a `//` block, not a
// `/** @module */` comment, so TypeDoc finds no comment of its own for them; the summary is the
// first sentence of that block, and the group follows the module's folder
// (scripts/docs-summary.ts). A module that opens with no `//` block is named in a warning and
// listed with no summary. It also points the toolbar's *Home* link at the site's home page from
// whatever depth a page sits at: TypeDoc writes a navigation link as given, the same on every page.
//
// It imports `typedoc`, which is installed outside the repository: pages/typedoc-resolve.ts finds
// it. It is not in the plugin's type check (tsconfig.json includes src/ and scripts/ only).
import { relative, resolve } from 'node:path'
import { Comment, CommentTag, Converter, ReflectionKind, Renderer } from 'typedoc'
import type { Application, Context, DeclarationReflection, PageEvent } from 'typedoc'
import { groupOf, moduleName, moduleSummary } from '../scripts/docs-summary.ts'

const SOURCE_ROOT = resolve(import.meta.dirname, '..', 'src')

/** What pages/typedoc.json writes as the *Home* link's address, replaced on each page. */
export const HOME_PLACEHOLDER = '@home'

/** The address of the site's home page from a page of the reference (`modules/core_b2c.html`). */
export function homeFrom(pageUrl: string): string {
  return '../'.repeat(pageUrl.split('/').length)
}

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
  app.renderer.on(Renderer.EVENT_END_PAGE, (page: PageEvent) => {
    if (page.contents === undefined) return
    page.contents = page.contents.replaceAll(`href="${HOME_PLACEHOLDER}"`, `href="${homeFrom(page.url)}"`)
  })
}
