// The find bar's DOM, at the top of the editor: a field for the query with match case and whole
// word, the count, previous, next and close; under it, for replace, a field and replace one and
// all; or, for go to line, one field. Enter and Shift+Enter in the query go to the next and previous
// match, Enter in the replacement replaces the match selected, Escape closes the bar and gives the
// focus back to the text. A replace all refused (the text changed since the count) says so in one
// line under the replacement, until the next action. Every text is set with `textContent` or an attribute, from the editor's
// i18n.ts. What it does is session.ts's; this only draws it and forwards events.
import type { SurfaceView } from '../surface/view'
import type { messages } from '../i18n'
import type { BarMode, FindSession } from './session'
import { countText } from './session'
import { COMMAND_SHORTCUTS } from './keys'

type Key = keyof (typeof messages)['en']
export type Word = (key: Key, vars?: Record<string, string | number>) => string

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  parent.appendChild(node)
  return node
}

function button(parent: HTMLElement, className: string, label: string, text = ''): HTMLButtonElement {
  const node = make('button', `ed-fb-button ${className}`, parent)
  node.type = 'button'
  node.title = label
  node.setAttribute('aria-label', label)
  node.textContent = text
  // A press keeps the focus where it is (the field), as a toolbar's buttons do.
  node.addEventListener('mousedown', (event) => event.preventDefault())
  return node
}

export class FindBar {
  readonly element: HTMLDivElement
  private readonly session: FindSession
  private readonly view: SurfaceView
  private readonly word: Word
  private readonly isMac: boolean
  private readonly findRow: HTMLDivElement
  private readonly replaceRow: HTMLDivElement
  private readonly gotoRow: HTMLDivElement
  private readonly query: HTMLInputElement
  private readonly replacement: HTMLInputElement
  private readonly goto: HTMLInputElement
  private readonly gotoMessage: HTMLSpanElement
  private readonly count: HTMLSpanElement
  private readonly expand: HTMLButtonElement
  private readonly caseButton: HTMLButtonElement
  private readonly wordButton: HTMLButtonElement
  private readonly replaceOneButton: HTMLButtonElement
  private readonly replaceAllButton: HTMLButtonElement
  private readonly replaceMessage: HTMLDivElement
  private queued = false

  constructor(view: SurfaceView, session: FindSession, word: Word, isMac: boolean) {
    this.view = view
    this.session = session
    this.word = word
    this.isMac = isMac
    const mod = isMac ? 'Cmd' : 'Ctrl'
    const shortcut = (name: keyof typeof COMMAND_SHORTCUTS) => COMMAND_SHORTCUTS[name].replace('Mod', mod)
    this.element = document.createElement('div')
    this.element.className = 'ed-findbar'
    this.element.setAttribute('role', 'search')
    this.element.setAttribute('aria-label', word('findBar'))
    this.element.hidden = true

    this.findRow = make('div', 'ed-fb-row', this.element)
    this.expand = button(this.findRow, 'ed-fb-icon ed-fb-expand', `${word('toggleReplace')} (${shortcut('replace')})`)
    this.query = make('input', 'ed-fb-input', this.findRow)
    this.query.type = 'text'
    this.query.spellcheck = false
    this.query.placeholder = word('findLabel')
    this.query.setAttribute('aria-label', `${word('findLabel')} (${shortcut('find')})`)
    this.caseButton = button(this.findRow, 'ed-fb-option', word('matchCase'), word('matchCaseShort'))
    this.wordButton = button(this.findRow, 'ed-fb-option ed-fb-word', word('wholeWord'), word('wholeWordShort'))
    this.count = make('span', 'ed-fb-count', this.findRow)
    this.count.setAttribute('aria-live', 'polite')
    const previous = button(this.findRow, 'ed-fb-icon ed-fb-up', word('previousMatch'))
    const next = button(this.findRow, 'ed-fb-icon ed-fb-down', word('nextMatch'))
    const close = button(this.findRow, 'ed-fb-icon ed-fb-close', word('closeBar'))

    this.replaceRow = make('div', 'ed-fb-row ed-fb-indent', this.element)
    this.replacement = make('input', 'ed-fb-input', this.replaceRow)
    this.replacement.type = 'text'
    this.replacement.spellcheck = false
    this.replacement.placeholder = word('replaceLabel')
    this.replacement.setAttribute('aria-label', word('replaceLabel'))
    this.replaceOneButton = button(this.replaceRow, '', word('replaceOneHint'), word('replaceOne'))
    this.replaceAllButton = button(this.replaceRow, '', word('replaceAll'), word('replaceAll'))
    this.replaceMessage = make('div', 'ed-fb-note', this.element)
    this.replaceMessage.setAttribute('role', 'status')
    this.replaceMessage.hidden = true

    this.gotoRow = make('div', 'ed-fb-row', this.element)
    this.goto = make('input', 'ed-fb-input', this.gotoRow)
    this.goto.type = 'text'
    this.goto.inputMode = 'numeric'
    this.goto.setAttribute('aria-label', `${word('gotoLabel')} (${shortcut('gotoLine')})`)
    this.gotoMessage = make('span', 'ed-fb-message', this.gotoRow)
    this.gotoMessage.setAttribute('aria-live', 'polite')
    const gotoClose = button(this.gotoRow, 'ed-fb-icon ed-fb-close', word('closeBar'))

    this.query.addEventListener('input', () => {
      this.showReplaceMessage('')
      this.session.search(this.query.value)
      this.revealSelection()
      this.refresh()
    })
    this.query.addEventListener('keydown', (event) => this.fieldKey(event, 'query'))
    this.replacement.addEventListener('input', () => {
      this.showReplaceMessage('')
      this.session.finder.replacement = this.replacement.value
    })
    this.replacement.addEventListener('keydown', (event) => this.fieldKey(event, 'replacement'))
    this.goto.addEventListener('keydown', (event) => this.fieldKey(event, 'goto'))
    this.goto.addEventListener('input', () => this.showGotoMessage(''))
    this.caseButton.addEventListener('click', () => this.toggle('caseSensitive'))
    this.wordButton.addEventListener('click', () => this.toggle('wholeWord'))
    previous.addEventListener('click', () => this.step(-1))
    next.addEventListener('click', () => this.step(1))
    close.addEventListener('click', () => this.close())
    gotoClose.addEventListener('click', () => this.close())
    this.expand.addEventListener('click', () => this.open(this.session.mode === 'replace' ? 'find' : 'replace', false))
    this.replaceOneButton.addEventListener('click', () => this.replaceOne())
    this.replaceAllButton.addEventListener('click', () => this.replaceAll())
    view.root.appendChild(this.element)
  }

  get isOpen(): boolean {
    return this.session.mode !== null
  }

  /** Opens a part of the bar; `seed` takes the query from the selection (a key), not when toggling replace. */
  open(mode: BarMode, seed = true): void {
    const wasOpen = this.isOpen
    if (seed || !wasOpen) {
      const query = this.session.start(mode)
      if (mode !== 'goto') this.query.value = query
    } else this.session.mode = mode
    this.element.hidden = false
    this.findRow.hidden = mode === 'goto'
    this.replaceRow.hidden = mode !== 'replace'
    this.gotoRow.hidden = mode !== 'goto'
    this.showReplaceMessage('')
    this.expand.setAttribute('aria-expanded', String(mode === 'replace'))
    const readOnly = this.view.model.readOnly
    this.replacement.disabled = readOnly
    this.expand.disabled = readOnly && mode !== 'replace'
    if (mode === 'goto') {
      this.goto.value = ''
      this.goto.placeholder = this.word('gotoPlaceholder', { count: this.view.model.buffer.lineCount })
      this.showGotoMessage('')
      this.goto.focus()
    } else {
      this.revealSelection()
      const field = mode === 'replace' && seed === false ? this.replacement : this.query
      field.focus()
      field.select()
    }
    this.refresh()
    this.view.refreshRanges()
  }

  /** Closes the bar and gives the focus back to the text. */
  close(): void {
    if (!this.isOpen) return
    this.session.close()
    this.element.hidden = true
    this.view.refreshRanges()
    this.view.focus()
  }

  /** The text or the selection changed: the count again, once per frame. */
  changed(): void {
    if (!this.isOpen || this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      this.refresh()
    })
  }

  /** The count and the state of the buttons now. */
  refresh(): void {
    if (!this.isOpen || this.session.mode === 'goto') return
    const summary = this.session.summary()
    this.count.textContent = this.query.value ? countText(summary, this.word) : ''
    this.count.classList.toggle('ed-fb-none', Boolean(this.query.value) && summary.total === 0)
    this.caseButton.setAttribute('aria-pressed', String(this.session.options.caseSensitive))
    this.wordButton.setAttribute('aria-pressed', String(this.session.options.wholeWord))
    const none = summary.total === 0 || this.view.model.readOnly
    this.replaceOneButton.disabled = none
    this.replaceAllButton.disabled = none
  }

  private fieldKey(event: KeyboardEvent, field: 'query' | 'replacement' | 'goto'): void {
    if (event.isComposing) return
    const mod = this.isMac ? event.metaKey : event.ctrlKey
    const key = event.key
    let handled = true
    if (key === 'Escape' && !mod && !event.altKey) this.close()
    else if (key === 'Enter' && !mod && !event.altKey) {
      if (field === 'query') this.step(event.shiftKey ? -1 : 1)
      else if (field === 'replacement') this.replaceOne()
      else this.gotoLine()
    } else if (mod && !event.altKey && !event.shiftKey && (key === 'f' || key === 'F')) this.open('find')
    else if (mod && !event.altKey && !event.shiftKey && (key === 'h' || key === 'H') && !this.view.model.readOnly) this.open('replace')
    else if (mod && !event.altKey && !event.shiftKey && (key === 'g' || key === 'G')) this.open('goto')
    else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  private toggle(option: 'caseSensitive' | 'wholeWord'): void {
    this.showReplaceMessage('')
    const options = { ...this.session.options, [option]: !this.session.options[option] }
    this.session.search(this.query.value, options)
    this.revealSelection()
    this.refresh()
    this.query.focus()
  }

  private step(dir: -1 | 1): void {
    this.showReplaceMessage('')
    if (dir < 0) this.session.previous()
    else this.session.next()
    this.revealSelection()
    this.refresh()
  }

  private replaceOne(): void {
    this.showReplaceMessage('')
    this.session.replaceOne()
    this.revealSelection()
    this.refresh()
  }

  private replaceAll(): void {
    const { refused } = this.session.replaceAll()
    this.showReplaceMessage(refused ? this.word('replaceAllRefused') : '')
    this.refresh()
  }

  /** The line under the replacement: why a replace all did nothing, or none. */
  private showReplaceMessage(text: string): void {
    this.replaceMessage.textContent = text
    this.replaceMessage.hidden = !text
  }

  private gotoLine(): void {
    const done = this.session.goto(this.goto.value, (line, column) => {
      this.close()
      this.view.revealLine(line, column)
    })
    if (!done) this.showGotoMessage(this.word('gotoInvalid'))
  }

  private showGotoMessage(text: string): void {
    this.gotoMessage.textContent = text
    this.goto.setAttribute('aria-invalid', String(Boolean(text)))
  }

  private revealSelection(): void {
    this.view.revealCaret(true)
  }
}
