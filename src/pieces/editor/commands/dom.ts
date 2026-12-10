// The editing commands in the editor frame (phase 11.2): find and replace and go to line in a bar
// at the top, the occurrences of the word at the caret and the matching bracket or tag drawn
// behind the text, brackets and quotes closed as they are typed, and the line commands (comment,
// move, duplicate). Keys come through the surface's key handlers (`addKeyHandler`), added after the
// language features' (app.ts), so an open pop-up takes Escape, Enter and the arrows first; an
// Escape with no pop-up open closes the bar. Every command is a function over the model (find.ts,
// lines.ts, comment.ts, pairs.ts); this only wires them to the view.
import type { Language } from '../highlight/language'
import type { EditorModel } from '../surface/model'
import type { RangeMark, SurfaceView } from '../surface/view'
import { FindBar, type Word } from './bar'
import { commentStyle, toggleComment } from './comment'
import { commandKey, type EditorCommand } from './keys'
import { duplicateLines, moveLines, selectedLines } from './lines'
import { highlightContext, PairAid } from './pairs'
import { findRanges, occurrenceRanges } from './ranges'
import { FindSession } from './session'
import { COMMAND_STYLES } from './styles'
import { SyntaxReader } from './syntax'

/** How long the caret rests before the matching bracket or tag is looked for: typing never waits for it. */
export const MATCH_DELAY_MS = 80
/** The longest the look waits for the frame to be idle once the caret rests. */
export const MATCH_IDLE_MS = 500

/** Runs `run` once the frame is idle (or soon, where it cannot tell); returns how to call it off. */
function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: MATCH_IDLE_MS })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(run, 0)
  return () => clearTimeout(id)
}

export type CommandsOptions = {
  view: SurfaceView
  model: EditorModel
  /** The file's language now (it changes once the file is named). */
  language: () => Language
  word: Word
}

/** What the key handler reads of a keydown event. */
export type CommandKeyEvent = { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; stopPropagation(): void }

/**
 * The commands' key handler, for the surface's `addKeyHandler`: a command's key runs it, and an
 * Escape with the bar open (one no pop-up took first) closes the bar and stays in the editor.
 */
export function commandKeyHandler(options: { bar: { readonly isOpen: boolean; close(): void }; run: (command: EditorCommand) => void; isMac: boolean }): (event: CommandKeyEvent) => boolean {
  return (event) => {
    const command = commandKey({ key: event.key, code: event.code, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey }, options.isMac)
    if (command) {
      options.run(command)
      return true
    }
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && options.bar.isOpen) {
      event.stopPropagation()
      options.bar.close()
      return true
    }
    return false
  }
}

export type CommandsHandle = {
  bar: FindBar
  /** What the bar does, and the reader of brackets and tags (for the tests and a live check). */
  session: FindSession
  syntax: SyntaxReader
  /** Runs a command as its key would (for a live check). */
  run(command: EditorCommand): void
  dispose(): void
}

/** Starts the editing commands on a surface: what app.ts calls once the language features have started. */
export function startCommands(options: CommandsOptions): CommandsHandle {
  const { view, model, language, word } = options
  const style = document.createElement('style')
  style.textContent = COMMAND_STYLES
  document.head.appendChild(style)
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
  const session = new FindSession(model)
  const bar = new FindBar(view, session, word, isMac)
  const syntax = new SyntaxReader(model, language)
  model.typingAid = new PairAid(model, { contextAt: highlightContext(view.highlighter, model.buffer), language })

  // Find's matches in view, the one selected apart.
  const findShown = () => bar.isOpen && session.mode !== 'goto'
  view.setRangeSource('find', (first, last, columns) => (findShown() ? findRanges(session.finder, first, last, columns) : []))
  // The word at the caret, everywhere it stands in view; none while the bar shows matches, so no
  // tint is laid over a match's (a whole-word search would otherwise tint every match twice).
  view.setRangeSource('occurrences', (first, last, columns) =>
    findShown() && session.finder.matches().length > 0 ? [] : occurrenceRanges(model, first, last, columns)
  )
  // The matching bracket or tag, looked for once the caret rests and the frame is idle: a key typed
  // meanwhile calls the look off, so typing never waits for a parse (syntax.ts, at most one per text).
  let matched: RangeMark[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelIdle: (() => void) | null = null
  view.setRangeSource('match', () => matched)
  const lookForMatch = () => {
    cancelIdle = null
    const head = model.selection.head
    const brackets = syntax.matchBracket(head)
    const tags = brackets ? null : syntax.matchTag(head)
    const found = brackets ?? tags
    const kind = brackets ? 'bracket' : 'tag'
    matched = found ? found.map((span) => ({ from: span.from, to: span.to, kind })) : []
    view.refreshRanges()
  }
  model.onUpdate((event) => {
    if (event.provisional) return
    if (matched.length > 0) {
      matched = []
      view.refreshRanges()
    }
    if (timer !== null) clearTimeout(timer)
    cancelIdle?.()
    cancelIdle = null
    timer = setTimeout(() => {
      timer = null
      cancelIdle = whenIdle(lookForMatch)
    }, MATCH_DELAY_MS)
    bar.changed()
  })

  const run = (command: EditorCommand): void => {
    switch (command) {
      case 'find':
        bar.open('find')
        return
      case 'replace':
        bar.open(model.readOnly ? 'find' : 'replace')
        return
      case 'gotoLine':
        bar.open('goto')
        return
      case 'toggleComment': {
        const { first, last } = selectedLines(model)
        const current = language()
        toggleComment(model, commentStyle(current, current === 'isml' && syntax.inScript(first, last)))
        break
      }
      case 'moveUp':
      case 'moveDown':
        moveLines(model, command === 'moveUp' ? -1 : 1)
        break
      case 'duplicateDown':
        duplicateLines(model)
        break
    }
    view.revealCaret()
  }

  let disposed = false
  // After the features' handler (app.ts starts them first): an Escape a pop-up took never comes here.
  const keys = commandKeyHandler({ bar, run, isMac })
  view.addKeyHandler((event) => !disposed && keys(event))

  return {
    bar,
    session,
    syntax,
    run,
    dispose() {
      disposed = true
      if (timer !== null) clearTimeout(timer)
      cancelIdle?.()
      model.typingAid = null
      view.setRangeSource('find', null)
      view.setRangeSource('occurrences', null)
      view.setRangeSource('match', null)
      bar.element.remove()
      style.remove()
    }
  }
}
