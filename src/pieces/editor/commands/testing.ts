// A stand-in document for the tests of the find bar (bar.ts) and the commands' wiring (dom.ts) in
// Node: elements with classes, attributes, children, text and listeners, a focus, the frame's
// `requestAnimationFrame` and `requestIdleCallback` run by hand, and a surface that keeps what the
// commands give it (key handlers, range sources). Only tests load it, never the frame.
import { Highlighter } from '../highlight/highlighter'
import { LEXERS, type Language } from '../highlight/language'
import type { Pos } from '../surface/buffer'
import { EditorModel } from '../surface/model'
import type { ColumnWindow, RangeMark, RangeSource } from '../surface/ranges'

type Listener = (event: FakeEvent) => void

export type FakeEvent = {
  type: string
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing: boolean
  defaultPrevented: boolean
  propagationStopped: boolean
  preventDefault(): void
  stopPropagation(): void
}

export function fakeEvent(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
  const event: FakeEvent = {
    type,
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      event.defaultPrevented = true
    },
    stopPropagation() {
      event.propagationStopped = true
    },
    ...init
  }
  return event
}

export class FakeElement {
  readonly tagName: string
  readonly owner: FakeDocument
  className = ''
  hidden = false
  disabled = false
  value = ''
  type = ''
  title = ''
  placeholder = ''
  spellcheck = true
  inputMode = ''
  parent: FakeElement | null = null
  readonly children: FakeElement[] = []
  readonly attributes = new Map<string, string>()
  readonly style = { properties: new Map<string, string>(), setProperty(name: string, value: string) { this.properties.set(name, value) } }
  private text = ''
  private readonly listeners = new Map<string, Listener[]>()

  constructor(tagName: string, owner: FakeDocument) {
    this.tagName = tagName
    this.owner = owner
  }

  readonly classList = {
    contains: (name: string) => this.className.split(/\s+/).includes(name),
    add: (name: string) => {
      if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim()
    },
    remove: (name: string) => {
      this.className = this.className
        .split(/\s+/)
        .filter((each) => each && each !== name)
        .join(' ')
    },
    toggle: (name: string, on?: boolean) => {
      const want = on ?? !this.classList.contains(name)
      if (want) this.classList.add(name)
      else this.classList.remove(name)
      return want
    }
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('')
  }

  set textContent(text: string) {
    this.text = text
    for (const child of this.children) child.parent = null
    this.children.length = 0
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    child.remove()
    child.parent = this
    this.children.push(child)
    return child
  }

  remove(): void {
    if (!this.parent) return
    const siblings = this.parent.children
    siblings.splice(siblings.indexOf(this), 1)
    this.parent = null
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    const at = list.indexOf(listener)
    if (at >= 0) list.splice(at, 1)
  }

  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const event = fakeEvent(type, init)
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
    return event
  }

  focus(): void {
    this.owner.activeElement = this
  }

  select(): void {
    this.owner.selected = this
  }

  /** The first element under this one (itself included) that has every class named. */
  find(classes: string): FakeElement | null {
    const wanted = classes.split(/\s+/)
    if (wanted.every((name) => this.classList.contains(name))) return this
    for (const child of this.children) {
      const found = child.find(classes)
      if (found) return found
    }
    return null
  }

  /** Every element under this one with every class named. */
  findAll(classes: string, out: FakeElement[] = []): FakeElement[] {
    const wanted = classes.split(/\s+/)
    if (wanted.every((name) => this.classList.contains(name))) out.push(this)
    for (const child of this.children) child.findAll(classes, out)
    return out
  }

  /** Whether this element and every one above it are shown. */
  get shown(): boolean {
    return !this.hidden && (this.parent ? this.parent.shown : true)
  }
}

export class FakeDocument {
  activeElement: FakeElement | null = null
  selected: FakeElement | null = null
  readonly head: FakeElement
  readonly body: FakeElement

  constructor() {
    this.head = new FakeElement('head', this)
    this.body = new FakeElement('body', this)
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this)
  }
}

type Globals = { document?: unknown; requestAnimationFrame?: unknown; requestIdleCallback?: unknown; cancelIdleCallback?: unknown; navigator?: unknown }

/** The frames and idle callbacks asked for, run by hand. */
export type FrameQueue = { frames: (() => void)[]; idle: Map<number, () => void>; flushFrames(): void; flushIdle(): void }

/** Puts the stand-in document and the frame's callbacks in place; `restore` takes them away. */
export function installDom(): { document: FakeDocument; queue: FrameQueue; restore(): void } {
  const scope = globalThis as unknown as Globals
  const saved: Globals = { document: scope.document, requestAnimationFrame: scope.requestAnimationFrame, requestIdleCallback: scope.requestIdleCallback, cancelIdleCallback: scope.cancelIdleCallback }
  const document = new FakeDocument()
  let next = 1
  const queue: FrameQueue = {
    frames: [],
    idle: new Map(),
    flushFrames() {
      const frames = queue.frames.splice(0)
      for (const frame of frames) frame()
    },
    flushIdle() {
      const idle = [...queue.idle.values()]
      queue.idle.clear()
      for (const run of idle) run()
    }
  }
  scope.document = document
  scope.requestAnimationFrame = (run: () => void) => {
    queue.frames.push(run)
    return queue.frames.length
  }
  scope.requestIdleCallback = (run: () => void) => {
    const id = next++
    queue.idle.set(id, run)
    return id
  }
  scope.cancelIdleCallback = (id: number) => queue.idle.delete(id)
  return {
    document,
    queue,
    restore() {
      Object.assign(scope, saved)
      for (const key of Object.keys(saved) as (keyof Globals)[]) if (saved[key] === undefined) delete scope[key]
    }
  }
}

/** A surface that keeps what the commands give it, over a real model and highlighter. */
export class FakeView {
  readonly model: EditorModel
  readonly highlighter: Highlighter
  readonly root: FakeElement
  readonly keyHandlers: ((event: FakeEvent) => boolean)[] = []
  readonly sources = new Map<string, RangeSource>()
  refreshed = 0
  focused = 0
  revealed: { line: number; column: number }[] = []

  constructor(document: FakeDocument, text: string, language: Language = 'javascript', options: { readOnly?: boolean } = {}) {
    this.model = new EditorModel(text, options)
    this.highlighter = new Highlighter(this.model.buffer, LEXERS[language])
    this.root = document.createElement('div')
    document.body.appendChild(this.root)
  }

  setRangeSource(name: string, source: RangeSource | null): void {
    if (source) this.sources.set(name, source)
    else this.sources.delete(name)
  }

  refreshRanges(): void {
    this.refreshed++
  }

  addKeyHandler(handler: (event: FakeEvent) => boolean): void {
    this.keyHandlers.push(handler)
  }

  revealCaret(): void {}

  revealLine(line: number, column = 1): void {
    this.revealed.push({ line, column })
    this.model.setSelection({ line: line - 1, col: column - 1 })
  }

  focus(): void {
    this.focused++
  }

  /** A key down through the surface's handlers, in the order they were added; the event after. */
  key(key: string, init: Partial<FakeEvent> = {}): FakeEvent & { taken: boolean } {
    const event = fakeEvent('keydown', { key, ...init })
    const taken = this.keyHandlers.some((handler) => handler(event))
    return Object.assign(event, { taken })
  }

  /** What every source draws on all the lines, whole lines in view. */
  ranges(): RangeMark[] {
    const buffer = this.model.buffer
    const columns = (line: number): ColumnWindow => ({ from: 0, to: buffer.line(line).length })
    return [...this.sources.values()].flatMap((source) => source(0, buffer.lineCount - 1, columns))
  }

  /** The text of each range of a kind. */
  rangeTexts(kind: string): string[] {
    return this.ranges()
      .filter((range) => range.kind === kind)
      .map((range) => `${range.from.line}:${range.from.col}:${this.model.buffer.slice(range.from as Pos, range.to as Pos)}`)
  }
}
