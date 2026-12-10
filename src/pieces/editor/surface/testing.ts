// A stand-in document for the tests of the surface's view (view.ts) in Node: elements with classes,
// a style, children, `innerHTML` kept as the string written, a box each test can set, listeners
// and events dispatched by hand, the frame's `requestAnimationFrame` and `requestIdleCallback` run
// by hand, a scroller that clamps its `scrollTop` as a browser does, and what else the
// view reads of a browser (`getComputedStyle`, `ResizeObserver`, `window`'s listeners). With no
// layout, a character is 8 pixels wide and a line 20 pixels high, the view's own fallbacks. Only
// tests load it, never the frame.
import { LEXERS, type Language } from '../highlight/language'
import { EditorModel } from './model'
import { SurfaceView } from './view'

type Listener = (event: Record<string, unknown>) => void

/** A box as `getBoundingClientRect` gives it. */
export type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }

const box = (left = 0, top = 0, width = 0, height = 0): Box => ({ left, top, width, height, right: left + width, bottom: top + height })

export class StandInElement {
  className = ''
  value = ''
  hidden = false
  textContent = ''
  scrollLeft = 0
  clientHeight = 0
  clientWidth = 0
  readonly offsetWidth = 0
  parentNode: StandInElement | null = null
  readonly childNodes: StandInElement[] = []
  readonly attributes = new Map<string, string>()
  readonly style: Record<string, string> & { setProperty(name: string, value: string): void }
  private html = ''
  private readonly listeners = new Map<string, Listener[]>()
  rect: Box = box()
  private scrolled = 0

  /**
   * As a browser holds it: an element whose first child has a height in pixels (the scroller, its
   * `.ed-inner`) clamps what is written to that height less its own, when it is written; growing
   * the content afterwards scrolls nothing.
   */
  get scrollTop(): number {
    return this.scrolled
  }

  set scrollTop(value: number) {
    const content = parseFloat(this.childNodes[0]?.style.height ?? '')
    this.scrolled = Number.isFinite(content) ? Math.max(0, Math.min(value, content - this.clientHeight)) : value
  }

  constructor(readonly tagName: string) {
    const properties: Record<string, string> = {}
    this.style = Object.assign(properties, {
      setProperty(name: string, value: string) {
        properties[name] = value
      }
    })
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

  get innerHTML(): string {
    return this.html
  }

  set innerHTML(html: string) {
    this.html = html
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes.length = 0
  }

  get firstChild(): StandInElement | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): StandInElement | null {
    const siblings = this.parentNode?.childNodes
    return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null
  }

  appendChild(child: StandInElement): StandInElement {
    return this.insertBefore(child, null)
  }

  insertBefore(child: StandInElement, before: StandInElement | null): StandInElement {
    child.parentNode?.removeChild(child)
    child.parentNode = this
    const at = before ? this.childNodes.indexOf(before) : -1
    if (at < 0) this.childNodes.push(child)
    else this.childNodes.splice(at, 0, child)
    return child
  }

  removeChild(child: StandInElement): StandInElement {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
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

  /** Calls the listeners of an event, with `init` as its fields; the event after. */
  dispatch(type: string, init: Record<string, unknown> = {}): Record<string, unknown> {
    const event: Record<string, unknown> = { type, button: 0, detail: 1, defaultPrevented: false, preventDefault: () => (event.defaultPrevented = true), ...init }
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
    return event
  }

  getBoundingClientRect(): Box {
    return this.rect
  }

  getContext(): null {
    return null
  }

  focus(): void {}

  select(): void {}

  /** The first element under this one (itself included) with every class named. */
  find(classes: string): StandInElement | null {
    const wanted = classes.split(/\s+/)
    if (wanted.every((name) => this.classList.contains(name))) return this
    for (const child of this.childNodes) {
      const found = child.find(classes)
      if (found) return found
    }
    return null
  }
}

/** What an event's target is, for a part of a layer the view drew with `innerHTML`: its classes and attributes. */
export function drawnTarget(className: string, attributes: Record<string, string> = {}): { classList: { contains(name: string): boolean }; getAttribute(name: string): string | null } {
  return { classList: { contains: (name) => className.split(/\s+/).includes(name) }, getAttribute: (name) => attributes[name] ?? null }
}

const GLOBALS = ['document', 'requestAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'getComputedStyle', 'ResizeObserver', 'window'] as const
type Globals = Record<(typeof GLOBALS)[number], unknown>

/** The frames asked for, run by hand. */
export type Frames = { queued: (() => void)[]; flush(): void }

/** The idle callbacks asked for and not called off, run by hand. */
export type Idle = { queued: Map<number, () => void>; flush(): void }

/** Puts the stand-in document and the browser's globals in place; `restore` takes them away. */
export function installSurfaceDom(): { frames: Frames; idle: Idle; window: StandInElement; restore(): void } {
  const scope = globalThis as unknown as Globals
  const saved: Partial<Globals> = {}
  for (const key of GLOBALS) saved[key] = scope[key]
  const frames: Frames = {
    queued: [],
    flush() {
      // A draw may queue another: run until none is left, a bounded number of times.
      for (let i = 0; i < 10 && frames.queued.length > 0; i++) for (const frame of frames.queued.splice(0)) frame()
    }
  }
  let nextIdle = 0
  const idle: Idle = {
    queued: new Map(),
    flush() {
      const runs = [...idle.queued.values()]
      idle.queued.clear()
      for (const run of runs) run()
    }
  }
  const window = new StandInElement('window')
  scope.document = { createElement: (tag: string) => new StandInElement(tag) }
  scope.requestAnimationFrame = (run: () => void) => frames.queued.push(run)
  scope.requestIdleCallback = (run: () => void) => {
    idle.queued.set(++nextIdle, run)
    return nextIdle
  }
  scope.cancelIdleCallback = (id: number) => idle.queued.delete(id)
  scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontWeight: '400', fontSize: '13px', fontFamily: 'monospace' })
  scope.ResizeObserver = class {
    observe(): void {}
  }
  scope.window = window
  return {
    frames,
    idle,
    window,
    restore() {
      for (const key of Object.keys(saved) as (keyof Globals)[]) {
        if (saved[key] === undefined) delete scope[key]
        else scope[key] = saved[key]
      }
    }
  }
}

/** The pixels of the stand-in layout: a character's width and a line's height (the view's fallbacks). */
export const CHAR = 8
export const LINE = 20

/** A real surface over a model, in the stand-in document: the text layer's box at (`TEXT_LEFT`, 0), the view 400 pixels high. */
export const TEXT_LEFT = 60

export function surfaceOf(text: string, language: Language = 'javascript', height = 400): { view: SurfaceView; model: EditorModel; root: StandInElement; part(className: string): StandInElement } {
  const model = new EditorModel(text)
  const root = new StandInElement('div')
  const view = new SurfaceView(root as unknown as HTMLElement, model, { lexer: LEXERS[language], label: 'editor', isMac: false })
  const part = (className: string): StandInElement => {
    const found = root.find(className)
    if (!found) throw new Error(`no .${className}`)
    return found
  }
  const scroller = part('ed-scroller')
  scroller.clientHeight = height
  scroller.clientWidth = 800
  part('ed-text').rect = box(TEXT_LEFT, 0, 800, height)
  view.setFoldLanguage(language)
  view.readFolds()
  view.render()
  return { view, model, root, part }
}

/** The `translate(x, y)` or `translateY(y)` of each element of a layer's HTML, with the HTML of each. */
export function placed(html: string): { x: number; y: number; html: string }[] {
  const out: { x: number; y: number; html: string }[] = []
  const element = /<(div|span)\b[^>]*>/g
  for (let match = element.exec(html); match; match = element.exec(html)) {
    const both = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(match[0])
    const y = /translateY\((-?[\d.]+)px\)/.exec(match[0])
    if (both) out.push({ x: Number(both[1]), y: Number(both[2]), html: match[0] })
    else if (y) out.push({ x: 0, y: Number(y[1]), html: match[0] })
  }
  return out
}

/** The gutter's rows: each line number drawn (1-based), in order, and the classes of its fold mark and breakpoint mark. */
export function gutterRows(html: string): { number: number; fold: string | null; mark: string; title: string | null }[] {
  const rows: { number: number; fold: string | null; mark: string; title: string | null }[] = []
  const row = /<div class="ed-gutter-line[^"]*" data-line="(\d+)"><span class="ed-mark([^"]*)"[^>]*><\/span>(\d+)(<span class="ed-fold ([^"]*)"[^>]*title="([^"]*)")?/g
  for (let match = row.exec(html); match; match = row.exec(html)) {
    assert(Number(match[1]) + 1 === Number(match[3]), 'a row’s number is its line')
    rows.push({ number: Number(match[3]), fold: match[5] ?? null, mark: match[2].trim(), title: match[6] ?? null })
  }
  return rows
}

function assert(ok: boolean, message: string): void {
  if (!ok) throw new Error(message)
}
