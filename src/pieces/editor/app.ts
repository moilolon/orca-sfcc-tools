// The plugin's editor, started by the two entries of `contributes.customEditors` (main.ts for
// `.isml`, main-view.ts for `.js`, `.xml` and `.properties`): Orca transpiles them and loads them
// in an isolated editor frame, where they may import only relative files. It draws the surface
// (surface/view.ts) over the editing model, keeps the document in sync with Orca (sync.ts), colours
// the text with the engine's lexers (highlight/), takes Orca's editor typography and theme, and
// asks the worker which file it shows (locate-client.ts), with a one-line notice when it cannot
// tell. The language features of 7.2 (features/) start once the surface is drawn.
// The editing commands of 11.2 (commands/: find and replace, go to line, typing helps, line
// commands) start after them.
import { t } from '../../core/i18n'
import { startFeatures } from './features/dom'
import { startCommands } from './commands/dom'
import { attachDebug } from './debug/attach'
import { guessLanguage, languageOfPath, LEXERS } from './highlight/language'
import { IdentityStore, notNamedNotice } from './identity'
import { LocateClient } from './locate-client'
import { messages } from './i18n'
import { EditorModel } from './surface/model'
import { SurfaceView, type Typography } from './surface/view'
import { startSync } from './sync'
import { STYLES } from './styles'
import { bridgedFrameApi } from '../../core/refusal'

type Notice = { text: string; choices?: string[]; onChoose?: (path: string) => void; dismissible?: boolean }

/** How long the frame waits for `editor.locate`: Orca's longest request timeout. */
const LOCATE_TIMEOUT_MS = 120_000

/** Orca's frame API, its bridge to the worker bridged: the one place the frame reads Orca's global. */
const api = bridgedFrameApi(globalThis.orca)
const word = (key: keyof (typeof messages)['en'], vars?: Record<string, string | number>) => t(messages, api.locale, key, vars)

function skeleton(): { surface: HTMLDivElement; notice: HTMLDivElement } {
  const style = document.createElement('style')
  style.textContent = STYLES
  document.head.appendChild(style)
  const app = document.createElement('div')
  app.id = 'app'
  const notice = document.createElement('div')
  notice.className = 'ed-notice'
  notice.setAttribute('role', 'status')
  notice.hidden = true
  const surface = document.createElement('div')
  surface.id = 'surface'
  app.append(notice, surface)
  document.body.appendChild(app)
  return { surface, notice }
}

/** The notice line above the text: one line on why, and at most one choice. */
function showNotice(host: HTMLDivElement, notice: Notice | null): void {
  host.replaceChildren()
  host.hidden = notice === null
  if (!notice) return
  const text = document.createElement('span')
  text.className = 'ed-notice-text'
  text.textContent = notice.text
  host.appendChild(text)
  if (notice.choices && notice.onChoose) {
    const select = document.createElement('select')
    select.setAttribute('aria-label', word('pick'))
    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.textContent = word('pick')
    placeholder.disabled = true
    placeholder.selected = true
    select.appendChild(placeholder)
    for (const choice of notice.choices) {
      const option = document.createElement('option')
      option.value = choice
      option.textContent = choice
      select.appendChild(option)
    }
    const use = document.createElement('button')
    use.type = 'button'
    use.textContent = word('use')
    use.disabled = true
    select.addEventListener('change', () => (use.disabled = !select.value))
    const choose = notice.onChoose
    use.addEventListener('click', () => {
      if (select.value) choose(select.value)
    })
    host.append(select, use)
  } else if (notice.dismissible) {
    const dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.textContent = word('dismiss')
    dismiss.addEventListener('click', () => showNotice(host, null))
    host.appendChild(dismiss)
  }
}

function typographyOf(value: unknown): Typography {
  const raw = (value ?? {}) as { cssFontFamily?: unknown; fontSize?: unknown; fontWeight?: unknown; lineHeight?: unknown; fontLigatures?: unknown }
  return {
    fontFamily: typeof raw.cssFontFamily === 'string' && raw.cssFontFamily ? raw.cssFontFamily : undefined,
    fontSize: typeof raw.fontSize === 'number' ? raw.fontSize : undefined,
    fontWeight: typeof raw.fontWeight === 'string' ? raw.fontWeight : undefined,
    lineHeight: typeof raw.lineHeight === 'number' ? raw.lineHeight : undefined,
    fontLigatures: typeof raw.fontLigatures === 'boolean' ? raw.fontLigatures : undefined
  }
}

/** Which contribution opened the editor: `isml` takes only `.isml`, `other` the rest. */
export type EditorKind = 'isml' | 'other'

async function main(kind: EditorKind): Promise<void> {
  const { surface, notice } = skeleton()
  const sync = await startSync(api)
  const model = new EditorModel(sync.initial, { readOnly: sync.readOnly })
  // Until the file is named, its language: a template for the `.isml` editor, else a guess among the others.
  const language = kind === 'isml' ? 'isml' : guessLanguage(sync.initial, ['javascript', 'xml', 'properties'])
  const view = new SurfaceView(surface, model, { lexer: LEXERS[language], label: word('editorLabel') })
  // Folding (11.3): its texts in Orca's language, and the ranges of the language guessed until the file is named.
  view.setFoldWords(word)
  view.setFoldLanguage(language)
  const identity = new IdentityStore()
  // Completion, hover, warnings, go to definition, signature help and references (7.2).
  const features = startFeatures({ api, view, model, identity, language: () => language })
  // Find and replace, go to line, typing helps and line commands (11.2): their keys after the
  // features', so an open pop-up takes Escape, Enter and the arrows first. The language is the named
  // file's once it is named.
  startCommands({
    view,
    model,
    word,
    language: () => {
      const current = identity.value
      return (current.state === 'identified' ? languageOfPath(current.path) : null) ?? language
    }
  })

  // Every edit goes to Orca (the session coalesces them); a composition in progress does not.
  model.onUpdate((event) => {
    if (event.textChanged && !event.provisional) sync.change(model.text())
  })
  let lastMerge = sync.lastMerge()
  sync.onReplace((text) => {
    model.replaceAll(text)
    const merge = sync.lastMerge()
    if (merge && merge !== lastMerge && merge.conflicts > 0) showNotice(notice, { text: word('merged'), dismissible: true })
    lastMerge = merge
    if (identity.value.state !== 'identified') void locate()
  })

  // Typography and theme from Orca: read once, then on every change.
  try {
    view.setTypography(typographyOf(await api.host.call('editor.readTypography')))
  } catch {
    // Orca's defaults stay.
  }
  api.on('editor.typography.changed', (typography) => view.setTypography(typographyOf(typography)))
  api.on('theme', () => view.redrawAll())

  // Which file this is: asked once the frame knows its workspace, again after a save.
  let workspaceId: string | null = null
  try {
    workspaceId = (await api.host.call('workspace.readContext'))?.workspaceId ?? null
  } catch {
    workspaceId = null
  }
  const client = new LocateClient(
    {
      // A workspace's first index can take a while on a busy disk: the longest wait Orca allows.
      locate: (input) => api.plugin.request('editor.locate', input, { timeoutMs: LOCATE_TIMEOUT_MS }),
      choose: (input) => api.plugin.request('editor.choose', input)
    },
    workspaceId,
    identity
  )
  identity.subscribe((current) => {
    if (current.state === 'identified') {
      const language = languageOfPath(current.path)
      if (language) view.setLexer(LEXERS[language])
      if (language) view.setFoldLanguage(language)
      showNotice(notice, null)
    } else if (current.state === 'ambiguous') {
      const total = current.candidates.length + current.more
      showNotice(notice, {
        text: current.more > 0 ? word('sameTextMore', { count: total, shown: current.candidates.length }) : word('sameText', { count: total }),
        choices: current.candidates,
        onChoose: (path) => void client.choose(model.text(), path)
      })
    } else if (current.state === 'unknown') {
      // With a workspace the notice says to save: a save names a file of a local workspace, inside
      // its folder, in a frame whose workspace is the tab's (`notNamedNotice` of identity.ts says
      // which cases it does not).
      showNotice(notice, { text: word(notNamedNotice(workspaceId)) })
    }
  })
  async function locate(): Promise<void> {
    const located = await client.locate(model.text())
    if (located.line) view.revealLine(located.line, located.column)
  }
  // 7.3: breakpoints in the margin, the stopped line and values while halted (debug/).
  const debug = attachDebug({ api, view, model, identity, sync, notify: (text) => showNotice(notice, { text, dismissible: true }) })
  // One pointer pop-up: while halted, the value first and the language hover under it.
  features.setValueSource(debug.valueAt)
  debug.onState(() => features.features.debugChanged())
  // A save names this editor's file only when this editor was the one flushed for it.
  api.on('editor.flush', () => {
    client.flushed(model.text())
    debug.flushed()
  })
  api.plugin.on('editor.saved', (payload) => {
    if (payload && typeof payload.path === 'string' && typeof payload.hash === 'string')
      void client.saved(payload, () => model.text()).then((whose) => whose === 'own' && debug.saved())
  })
  view.focus()
  await locate()
}

/** Starts the editor; `kind` says which contribution opened it, the only hint of the file's type before it is named. */
export function run(kind: EditorKind): void {
  main(kind).catch((error: unknown) => {
    // Without a document there is nothing to edit. Only the code reaches the log, never the text.
    console.error(`sfcc editor: ${(error as { code?: string } | null)?.code ?? 'failed to start'}`)
  })
}
