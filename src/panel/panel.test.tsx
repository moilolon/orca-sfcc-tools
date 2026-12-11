// The panel over a stubbed worker: the setup view for each answer of core.status, in English and
// in Spanish; the bar of views, the remembered view and the status line; and what a piece's
// section can do without the panel knowing the piece.
//
// Nothing here says what the pieces of the plugin are today. The panel is tested over sections
// written in this file, and the plugin's own panel only against what `SECTIONS` and the piece
// ids say, so a phase that delivers a piece from its folder never has to edit this file.
import { atom, Button, plugin, read, Row, set, Stack, Text, Tree, type OrcaNode } from 'orca'
import { afterEach, assert, hostError, mount, test, type TestPanel } from 'orca/testing'
import { PIECE_IDS, type PanelSection } from '../core/piece'
import { refusedAnswer } from '../core/refusal'
import { DEFAULT_SETTINGS } from '../core/settings'
import type { CoreStatus } from '../protocol'
import * as panelModule from './panel'
import { createPanel, LABEL_MAX_CHARS, ORCA_LIMITS, SLOW_VIEW_MS, treeCost, VIEW_BUDGET } from './panel'
import { CHECKS } from './checks'
import { mergeScenarios, opensOwnView, READY_STATUS, viewOf as namedView } from './scenarios'
import { SECTIONS } from './sections'
import { Actions, LABEL_COLUMN_MAX_PX, LABEL_GAP_PX, labelColumnWidth, labelTextWidth, longestWord, NOTICE_MAX_CHARS, RichRow, Section, ViewHeader } from './ui'
import { BAR_KEY, SETUP_VIEW, viewBoxKey } from './views'
import { orcaHost } from '../core/test-support'
import { row as listRow } from './testing'
import { refreshSetup } from './navigation'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const PIECES: CoreStatus['pieces'] = [...PIECE_IDS]
const FOUND: CoreStatus = {
  b2c: { found: true, version: '9.8.7' },
  config: 'ok',
  instances: { sandbox: 'ready', development: 'ready', staging: 'incomplete', production: 'absent' },
  pieces: PIECES
}
const ALL_READY: CoreStatus = { ...FOUND, instances: { sandbox: 'ready', development: 'ready', staging: 'ready', production: 'ready' } }
const MISSING: CoreStatus = {
  b2c: { found: false, version: null, reason: 'b2c_not_found' },
  config: 'missing',
  instances: { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' },
  pieces: PIECES
}

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']

function hostAnswering(status: CoreStatus | Error, settings: Record<string, string> = {}) {
  return orcaHost({
    capabilities: CAPABILITIES,
    settings,
    requests: {
      'core.status': () => {
        if (status instanceof Error) throw status
        return status
      }
    }
  })
}

function requestsOf(target: TestPanel): number {
  return target.host.calls.filter((call) => call.method === 'plugin.request').length
}

/** A section that draws nothing, as a piece not yet delivered has it. */
function stub(id: PanelSection['id'], en: string, es: string): PanelSection {
  return { id, icon: 'code', title: (locale) => (locale.startsWith('es') ? es : en), delivered: false, hasView: true, render: () => null }
}

/** A delivered section with a view whose body is one text. */
function viewOf(id: PanelSection['id'], en: string, es: string, body: string | null = `${en} body`): PanelSection {
  return { id, icon: 'cloud', title: (locale) => (locale.startsWith('es') ? es : en), delivered: true, hasView: true, render: () => (body === null ? null : <Text>{body}</Text>) }
}

/** The panel over sections of this file: what core draws, whatever the pieces are. */
function panelOver(sections: readonly PanelSection[]) {
  const { setup, Panel } = createPanel(sections)
  return { default: Panel, setup }
}

/** No piece delivered: the setup view alone. */
const CORE = panelOver([stub('errors', 'Errors', 'Errores'), stub('debugger', 'Debugger', 'Depurador')])

/** Two views, a delivered piece with no view, and one not delivered. */
const VIEWS = panelOver([
  { ...stub('isml', 'ISML', 'ISML'), delivered: true, hasView: false },
  viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'),
  viewOf('errors', 'Errors', 'Errores'),
  stub('debugger', 'Debugger', 'Depurador')
])

// ---------------------------------------------------------------------------------------------
// The setup view, alone while no piece is delivered

/**
 * The setup view's header: its title, the view's first text, and the subtitle beside it in the
 * same box, as drawn.
 */
function headerOf(target: TestPanel): string[] {
  const view = target.find({ testId: viewBoxKey(SETUP_VIEW) })
  assert.ok(view, 'the setup view is drawn')
  const texts = target.findAll({ type: 'Text' }).filter((item) => item.path.startsWith(`${view.path}/`))
  assert.ok(texts.length > 0, 'the setup view has a header')
  const box = texts[0].path.slice(0, texts[0].path.lastIndexOf('/') + 1)
  return texts.filter((item) => item.path.startsWith(box) && !item.path.slice(box.length).includes('/')).map((item) => item.text)
}

/** The title of a row of the setup view (an environment, a piece), or null with no such row. */
function rowOf(target: TestPanel, name: string) {
  return target.find({ type: 'Text', text: name })
}

/** The path of the element that holds `path`'s element. */
function parentPath(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

/** The line of a row's title, from the title's path: the title stands in its box on that line. */
function titleLine(path: string): string {
  return parentPath(parentPath(path))
}

/** What a row of the setup view says under its name (why it is not ready), or null with no row. */
function reasonOf(target: TestPanel, name: string): unknown {
  const title = rowOf(target, name)
  if (!title) return null
  // The row's list item holds the line of its title (in its box) and pills, then its subtitle.
  const body = parentPath(titleLine(title.path))
  const under = target.findAll({ type: 'Text' }).find((item) => parentPath(item.path) === body)
  return under?.text
}

/** The pills on a row's own line, beside its title. */
function pillsBeside(target: TestPanel, name: string): string[] {
  const title = rowOf(target, name)
  assert.ok(title, `a row for ${name}`)
  const line = titleLine(title.path)
  return target
    .findAll({ type: 'Badge' })
    .filter((badge) => badge.path.startsWith(`${line}/`))
    .map((badge) => badge.text ?? '')
}

/** The line of a control on one line, from its label's path: the label stands in its column's box. */
function fieldLine(labelPath: string): string {
  return parentPath(parentPath(labelPath))
}

/** The least width of the label column a control's label stands in, or undefined when it has none. */
function columnOf(target: TestPanel, label: Pick<NonNullable<ReturnType<TestPanel['find']>>, 'path'>): number | undefined {
  const least = target.findAll({ type: 'Box' }).find((box) => box.path === parentPath(label.path))?.props.minWidth
  // A row's body is a box of no least width (0), so its text may shrink: no column.
  return typeof least === 'number' && least > 0 ? least : undefined
}

/** The refusal said under a control, found by the label it shows; undefined with none. */
function refusalUnder(target: TestPanel, label: string): string | undefined {
  const shown = target.find({ type: 'Text', text: label })
  assert.ok(shown, `the label ${label} is drawn`)
  const refusals = target.findAll({ type: 'Text' }).filter((item) => item.props.tone === 'danger')
  // Under a control above, a value beside, or a control on one line (its label in a column): one,
  // two or three levels up.
  let holder = shown.path
  for (let up = 0; up < 4; up++) {
    holder = parentPath(holder)
    const under = refusals.find((item) => parentPath(item.path) === holder)
    if (under) return under.text
  }
  return undefined
}

test('with no piece delivered, the setup view is the whole panel and there is no bar', async () => {
  panel = await mount(CORE, { host: hostAnswering(FOUND), locale: 'en' })
  assert.deepEqual(barOf(panel), [])
  assert.deepEqual(headerOf(panel)[0], 'Setup')
  assert.ok(panel.find({ role: 'button', label: 'Refresh' }))
  assert.equal(panel.find({ type: 'Heading' }), null, 'a header of the plugin’s, not a heading')
  assert.ok(panel.find({ text: 'Found, version 9.8.7' }))
  assert.equal(panel.findAll({ type: 'Badge', text: 'Ready' }).length, 2)
  assert.equal(panel.findAll({ type: 'Badge', text: 'Incomplete' }).length, 1)
  assert.equal(panel.findAll({ type: 'Badge', text: 'Not configured' }).length, 1)
  // An incomplete and an absent environment each say why, in a few words, under their name.
  assert.equal(reasonOf(panel, 'Staging'), 'No usable credentials')
  assert.equal(reasonOf(panel, 'Production'), 'No host in dw.json')
  assert.equal(reasonOf(panel, 'Sandbox'), undefined)
  // The environments are rows of one line each, the state beside the name, their count in the
  // section's title; checking again once dw.json is fixed is the header's refresh.
  assert.ok(panel.find({ type: 'Collapsible', label: 'Environments (4)' }))
  assert.equal(panel.find({ type: 'Button', text: 'Check again' }), null)
  assert.deepEqual(
    ['Sandbox', 'Development', 'Staging', 'Production'].map((name) => pillsBeside(panel!, name)),
    [['Ready'], ['Ready'], ['Incomplete'], ['Not configured']]
  )
  // A piece not delivered is not shown at all, and the empty list of pieces is not drawn.
  for (const name of ['Errors', 'Debugger', /^Pieces/, 'Coming']) assert.equal(panel.find({ text: name }) ?? panel.find({ label: name }), null, String(name))
  assert.equal(panel.find({ text: /No dw\.json/ }), null)
  assert.equal(panel.find({ text: /could not start/ }), null)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('asks the worker in the panel’s language', async () => {
  const host = hostAnswering(FOUND)
  panel = await mount(CORE, { host, locale: 'es-ES' })
  assert.deepEqual(host.calls.filter((call) => call.method === 'plugin.request').map((call) => call.params), [{ name: 'core.status', input: { locale: 'es-ES' }, timeoutMs: 60_000 }])
})

test('says the state of dw.json, the one file read, and points nowhere else for the settings', async () => {
  // A value an earlier version stored in Orca's settings is never read.
  panel = await mount(CORE, { host: hostAnswering(FOUND, { configFile: 'C:\\work\\shop\\config\\other-dw.json' }), locale: 'en' })
  assert.ok(panel.find({ text: 'Read' }))
  for (const gone of ['Source', 'Settings file', /Settings, SFCC Tools/, /other-dw|work\\shop/]) assert.equal(panel.find({ text: gone }), null, String(gone))
  assert.equal(panel.host.calls.filter((call) => call.method.startsWith('settings.')).length, 0, 'Orca’s settings are not read')
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering(FOUND), locale: 'es' })
  assert.ok(panel.find({ text: 'Leído' }))
  assert.equal(panel.find({ text: /Ajustes, SFCC Tools|Fichero de Ajustes/ }), null)
})

test('says which workspace the plugin is on, in the header, and why, in a few words, in both languages', async () => {
  const on = (name: string, reason: 'uploading' | 'focused' | 'kept'): CoreStatus => ({ ...FOUND, workspace: { name, reason } })
  const cases = [
    ['en', 'uploading', 'Setup', 'Why', 'It uploads'],
    ['en', 'focused', 'Setup', 'Why', 'It is focused'],
    ['en', 'kept', 'Setup', 'Why', 'Last with dw.json'],
    ['es', 'uploading', 'Configuración', 'Motivo', 'Es el que sube'],
    ['es', 'focused', 'Configuración', 'Motivo', 'Tiene el foco'],
    ['es', 'kept', 'Configuración', 'Motivo', 'Último con dw.json']
  ] as const
  for (const [locale, reason, title, why, words] of cases) {
    panel = await mount(CORE, { host: hostAnswering(on('garden-shop-fix', reason)), locale })
    assert.deepEqual(headerOf(panel), [title, 'garden-shop-fix'], `${locale} ${words}`)
    assert.ok(panel.find({ type: 'Collapsible', label: 'Workspace' }), 'the section that was dw.json file')
    assert.ok(panel.find({ text: why }))
    assert.ok(panel.find({ text: words }), `${locale} ${words}`)
    assert.deepEqual(panel.errors, [])
    panel.unmount()
  }
  // No workspace at all: said in the header, with no reason.
  panel = await mount(CORE, { host: hostAnswering({ ...FOUND, workspace: null }), locale: 'en' })
  assert.deepEqual(headerOf(panel), ['Setup', 'No workspace'])
  assert.equal(panel.find({ text: 'Why' }), null)
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering({ ...FOUND, workspace: null }), locale: 'es' })
  assert.deepEqual(headerOf(panel), ['Configuración', 'Ningún workspace'])
  panel.unmount()
  // A worker that does not say: no subtitle, no reason.
  panel = await mount(CORE, { host: hostAnswering(FOUND), locale: 'en' })
  assert.deepEqual(headerOf(panel), ['Setup'])
  assert.equal(panel.find({ text: 'Why' }), null)
})

test('says when b2c is missing, and why, pointing at its path; and that there is no dw.json', async () => {
  panel = await mount(CORE, { host: hostAnswering(MISSING), locale: 'en' })
  // b2c and the file are both not found.
  assert.equal(panel.findAll({ text: 'Not found' }).length, 2)
  assert.match(panel.summary().join('\n'), /b2c not found/)
  assert.ok(panel.find({ text: 'The b2c CLI was not found. Install it, or set its path below.' }))
  assert.match(panel.summary().join('\n'), /No dw\.json/)
  assert.ok(panel.find({ text: 'Add one at the workspace root.' }))
  assert.equal(panel.findAll({ text: 'Not configured' }).length, 4)
  // Each problem is a compact notice with one button: no paragraph.
  assert.equal(panel.findAll({ type: 'Callout' }).length, 2)
  // One button per notice; the header's refresh checks the environments again.
  assert.equal(panel.findAll({ type: 'Button', text: 'Check again' }).length, 2)
  // Without a file, four absences need no reason of their own.
  assert.equal(panel.find({ text: 'No host in dw.json' }), null)
  assert.equal(panel.find({ text: 'No usable credentials' }), null)
})

test('says a dw.json that is not JSON cannot be read, instead of four silent absences', async () => {
  panel = await mount(CORE, { host: hostAnswering({ ...MISSING, b2c: FOUND.b2c, config: 'invalid' }), locale: 'en' })
  assert.match(panel.summary().join('\n'), /dw\.json cannot be read/)
  assert.ok(panel.find({ text: 'It is not valid JSON.' }))
  assert.ok(panel.find({ text: 'Not valid JSON' }))
  assert.equal(panel.find({ text: 'Add one at the workspace root.' }), null)
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering({ ...MISSING, config: 'invalid' }), locale: 'es' })
  assert.match(panel.summary().join('\n'), /No se puede leer dw\.json/)
  assert.ok(panel.find({ text: 'No es JSON válido.' }))
})

test('in Spanish', async () => {
  panel = await mount(CORE, { host: hostAnswering(MISSING), locale: 'es' })
  assert.deepEqual(headerOf(panel), ['Configuración'])
  assert.equal(panel.findAll({ text: 'No encontrado' }).length, 2)
  assert.ok(panel.find({ text: /^No se ha encontrado el CLI b2c\. Instálalo/ }))
  assert.equal(panel.findAll({ type: 'Badge', text: 'Sin configurar' }).length, 4)
  assert.match(panel.summary().join('\n'), /No hay dw\.json/)
  assert.deepEqual(pillsBeside(panel, 'Desarrollo'), ['Sin configurar'])
  assert.ok(panel.find({ type: 'Button', text: 'Comprobar' }))
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering(FOUND), locale: 'es' })
  assert.equal(panel.findAll({ type: 'Badge', text: 'Listo' }).length, 2)
  assert.equal(panel.findAll({ type: 'Badge', text: 'Incompleto' }).length, 1)
  assert.equal(panel.findAll({ type: 'Badge', text: 'Sin configurar' }).length, 1)
  assert.equal(reasonOf(panel, 'Staging'), 'Sin credenciales válidas')
  assert.equal(reasonOf(panel, 'Producción'), 'Sin host en dw.json')
  assert.ok(panel.find({ role: 'button', label: 'Actualizar' }))
  assert.ok(panel.find({ type: 'Collapsible', label: 'Entornos (4)' }))
})

test('words a host error, a timeout included, and offers to try again', async () => {
  panel = await mount(CORE, { host: hostAnswering(hostError('timeout')), locale: 'en' })
  assert.match(panel.summary().join('\n'), /Something went wrong/)
  assert.ok(panel.find({ text: 'The plugin took too long to answer.' }))
  assert.ok(panel.find({ role: 'button', label: 'Refresh' }))
  await panel.press({ role: 'button', text: 'Try again' })
  assert.equal(requestsOf(panel), 2)
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering(hostError('timeout')), locale: 'es' })
  assert.ok(panel.find({ text: 'El plugin ha tardado demasiado en responder.' }))
  assert.ok(panel.find({ role: 'button', text: 'Reintentar' }))
})

test('words a failure that has no code as the panel’s own action_failed, in both languages', async () => {
  panel = await mount(CORE, { host: hostAnswering(new Error('no code here')), locale: 'en' })
  assert.ok(panel.find({ text: 'The action could not be completed.' }))
  assert.equal(panel.find({ text: /action_failed|no code here/ }), null)
  panel.unmount()
  panel = await mount(CORE, { host: hostAnswering(new Error('no code here')), locale: 'es' })
  assert.ok(panel.find({ text: 'No se ha podido completar la acción.' }))
})

// ---------------------------------------------------------------------------------------------
// The bar of views

/**
 * The buttons of the bar: those inside the bar's own container (`BAR_KEY`), found by their path.
 * Never by their look: a view draws solid and ghost buttons of its own.
 */
function barButtons(target: TestPanel) {
  const bars = target.findAll({ testId: BAR_KEY })
  assert.ok(bars.length <= 1, 'one bar at most')
  if (bars.length === 0) return []
  const inside = `${bars[0].path}/`
  return target.findAll({ type: 'Button' }).filter((button) => button.path.startsWith(inside))
}

/** The names in the bar, in order. */
function barOf(target: TestPanel): string[] {
  return barButtons(target).map((button) => button.text)
}

/** The views of VIEWS by name, as the bar shows them in English. */
const VIEW_NAMES: Record<string, string> = { sandbox: 'Sandbox and upload', errors: 'Errors', setup: 'Setup' }

/** The view drawn now, by the key of the box that holds it; its bar button agrees. */
function openView(target: TestPanel): string | null {
  const drawn = [SETUP_VIEW, ...PIECE_IDS].filter((view) => target.find({ testId: viewBoxKey(view) }))
  assert.ok(drawn.length <= 1, `one view drawn at most: ${drawn.join(', ')}`)
  const solid = barButtons(target).filter((button) => button.props.variant === 'solid')
  if (solid.length > 0) assert.equal(solid.length, 1, 'one view open in the bar')
  return drawn[0] ?? null
}

/** Opens a view from the bar, pressing the bar's own button even if a view has one alike. */
function pick(target: TestPanel, view: string): Promise<void> {
  const button = barButtons(target).find((item) => item.text === VIEW_NAMES[view])
  assert.ok(button, `the bar has ${VIEW_NAMES[view]}`)
  return target.press(button)
}

test('the bar holds one view per delivered piece that has one, then the setup view', async () => {
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en' })
  assert.deepEqual(barOf(panel), ['Sandbox and upload', 'Errors', 'Setup'])
  // The first view is open, with its body.
  assert.equal(openView(panel), 'sandbox')
  assert.ok(panel.find({ text: 'Sandbox and upload body' }))
  assert.equal(panel.find({ text: 'Errors body' }), null)
  // A piece with no view and one not delivered are not in the bar.
  assert.equal(panel.find({ text: /ISML|Debugger/ }), null)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
  panel.unmount()
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'es' })
  assert.deepEqual(barOf(panel), ['Sandbox y subida', 'Errores', 'Configuración'])
})

test('the setup view lists the delivered pieces discreetly, those with no view included', async () => {
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en' })
  await pick(panel, 'setup')
  assert.ok(panel.find({ type: 'Collapsible', label: 'Pieces (3)' }))
  // Each on one line, its state beside its name.
  for (const name of ['ISML', 'Sandbox and upload', 'Errors']) assert.deepEqual(pillsBeside(panel, name), ['Available'], name)
  assert.equal(panel.findAll({ type: 'Badge', text: 'Available' }).length, 3)
  assert.equal(panel.find({ label: 'Debugger' }), null)
  // Each led by its own icon, as its button in the bar, which opens its view the same way; a piece
  // with no view draws its icon disabled. No state mark: the pill says the state once.
  const bar = Object.fromEntries(panel.findAll({ type: 'Button' }).filter((button) => button.props.icon).map((button) => [button.text, button.props.icon]))
  for (const name of ['Sandbox and upload', 'Errors']) {
    const icon = panel.find({ type: 'IconButton', label: `Open ${name}` })
    assert.deepEqual([icon?.props.icon, icon?.disabled], [bar[name], false], name)
  }
  assert.deepEqual([panel.find({ type: 'IconButton', label: 'ISML' })?.disabled], [true])
  assert.equal(panel.find({ type: 'Spinner' }), null)
  // The setup itself is there, b2c's version with it; the status line does not repeat the version.
  assert.ok(panel.find({ text: 'Found, version 9.8.7' }))
  assert.equal(panel.find({ text: 'b2c 9.8.7' }), null)
  await panel.press({ role: 'button', label: 'Open Errors' })
  assert.equal(panel.persisted.plugin.view, 'errors')
  assert.ok(panel.find({ text: 'Errors body' }), 'the piece’s view is open')
})

test('the last view is remembered, and one that no longer exists falls back to the setup view', async () => {
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en' })
  await pick(panel, 'errors')
  assert.ok(panel.find({ text: 'Errors body' }))
  assert.equal(panel.persisted.plugin.view, 'errors')
  panel.unmount()
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en', persisted: { plugin: { view: 'errors' } } })
  assert.equal(openView(panel), 'errors')
  assert.ok(panel.find({ text: 'Errors body' }))
  panel.unmount()
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en', persisted: { plugin: { view: 'setup' } } })
  assert.equal(openView(panel), 'setup')
  panel.unmount()
  // Never picked: the first piece's view.
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en' })
  assert.equal(openView(panel), 'sandbox')
  panel.unmount()
  // A piece that is gone, or one with no view, is not a view to open: the setup view is.
  for (const view of ['debugger', 'isml', 'nothing']) {
    panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en', persisted: { plugin: { view } } })
    assert.equal(openView(panel), 'setup', view)
    panel.unmount()
  }
  panel = undefined
})

test('a piece still waiting for its first answer draws the loading state, never an empty one', async () => {
  const answered = atom(false)
  const waiting: PanelSection = { ...viewOf('errors', 'Errors', 'Errores'), render: () => (read(answered) ? <Text>Errors body</Text> : null) }
  panel = await mount(panelOver([waiting]), { host: hostAnswering(FOUND), locale: 'en' })
  assert.equal(panel.find({ type: 'Skeleton' })?.props.label, 'Loading Errors')
  assert.equal(panel.find({ type: 'EmptyState' }), null)
  assert.match(panel.summary().join('\n'), /Loading Errors/)
  // Its first answer replaces the placeholder.
  set(answered, true)
  await panel.settled()
  assert.equal(panel.find({ type: 'Skeleton' }), null)
  assert.ok(panel.find({ text: 'Errors body' }))
  panel.unmount()
  panel = await mount(panelOver([viewOf('errors', 'Errors', 'Errores', null)]), { host: hostAnswering(FOUND), locale: 'es' })
  assert.equal(panel.find({ type: 'Skeleton' })?.props.label, 'Cargando Errores')
})

/** A section whose render throws while `broken` says so, directly or from a component it draws. */
function throwingSection(state: { broken: boolean; nested?: boolean }): PanelSection {
  function Nested(): OrcaNode {
    throw new Error('render broke')
  }
  return {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => {
      if (!state.broken) return <Text>Errors body</Text>
      if (state.nested) return <Nested />
      throw new Error('render broke')
    }
  }
}

test('a view whose render throws shows an error state with a retry, keeping the bar and the status line', async () => {
  for (const nested of [false, true]) {
    const state = { broken: true, nested }
    const module = panelOver([viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), throwingSection(state)])
    panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'errors' } } })
    const label = nested ? 'from a component' : 'directly'
    assert.deepEqual(panel.errors, [], label)
    assert.equal(openView(panel), 'errors', label)
    assert.match(panel.summary().join('\n'), /Errors could not be drawn/, label)
    assert.ok(panel.find({ text: 'Try again, or open another view.' }), label)
    // The bar and the status line are still there, so the person can go elsewhere.
    assert.deepEqual(barOf(panel), ['Sandbox and upload', 'Errors', 'Setup'], label)
    assert.ok(panel.find({ role: 'button', label: 'Refresh' }), label)
    assert.equal(panel.persisted.plugin.viewFailed, 'errors', label)
    // Trying again draws the view again; once it draws, the failure is forgotten.
    await panel.press({ role: 'button', text: 'Try again' })
    assert.match(panel.summary().join('\n'), /Errors could not be drawn/, label)
    state.broken = false
    await panel.press({ role: 'button', text: 'Try again' })
    assert.ok(panel.find({ text: 'Errors body' }), label)
    assert.equal(panel.persisted.plugin.viewFailed, null, label)
    await pick(panel, 'sandbox')
    assert.ok(panel.find({ text: 'Sandbox and upload body' }), label)
    panel.unmount()
  }
  panel = await mount(panelOver([throwingSection({ broken: true })]), { host: hostAnswering(ALL_READY), locale: 'es' })
  assert.match(panel.summary().join('\n'), /No se ha podido dibujar Errores/)
  assert.ok(panel.find({ role: 'button', text: 'Reintentar' }))
})

test('a view built from the blocks draws and answers presses through the guard', async () => {
  const pressed: string[] = []
  const rows = ['first', 'second', 'third']
  const built: PanelSection = {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => (
      <Stack gap="md">
        <ViewHeader title="Errors" actions={[{ icon: 'check', label: 'Mark all seen', onPress: () => pressed.push('seen') }]} />
        <Section title="Log" count={rows.length} open onOpenChange={() => undefined}>
          {rows.map((row) => (
            <RichRow key={row} title={row} pills={[{ label: '1×', tone: 'failed' }]} onPress={() => pressed.push(row)} />
          ))}
          <Actions>
            <Button size="sm" onPress={() => pressed.push('read')}>
              Read now
            </Button>
          </Actions>
        </Section>
      </Stack>
    )
  }
  panel = await mount(panelOver([built]), { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.findAll({ type: 'ListItem' }).map((item) => item.text), rows.map((row) => `${row} 1×`))
  await panel.press(listRow('second'))
  await panel.press({ type: 'IconButton', label: 'Mark all seen' })
  await panel.press({ role: 'button', text: 'Read now' })
  assert.deepEqual(pressed, ['second', 'seen', 'read'])
})

test('the panel opens on the setup view when the remembered view failed on its last render', async () => {
  const module = panelOver([viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), throwingSection({ broken: true })])
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'errors', viewFailed: 'errors' } } })
  assert.equal(openView(panel), 'setup')
  assert.equal(panel.persisted.plugin.view, 'setup')
  assert.equal(panel.persisted.plugin.viewFailed, null)
  panel.unmount()
  // A failure of another view does not move the remembered one.
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'sandbox', viewFailed: 'errors' } } })
  assert.equal(openView(panel), 'sandbox')
})

// ---------------------------------------------------------------------------------------------
// The status line

const ATTENTION = /^(Setup unreadable|dw\.json invalid|b2c not found|Piece failed|No dw\.json|Incomplete environment|Configuración ilegible|dw\.json no válido|b2c no encontrado|Pieza fallida|No hay dw\.json|Entorno incompleto)$/

/** The status line's button to the setup view, or null. */
function attentionButton(target: TestPanel) {
  return target.find({ role: 'button', label: /^(Open setup|Abrir configuración)$/ })
}

/** What the status line says needs attention, or null; a button to the setup view goes with it. */
function attentionOf(target: TestPanel): string | null {
  const badge = target.findAll({ type: 'Badge' }).find((item) => ATTENTION.test(item.text))
  assert.equal(Boolean(badge), Boolean(attentionButton(target)), 'the words and the button go together')
  return badge?.text ?? null
}

/** The status line's facts: its buttons with a tooltip, as [name, icon, tone, tooltip]. */
function chipsOf(target: TestPanel): [string, unknown, unknown, unknown][] {
  return target.findAll({ type: 'Button' }).filter((button) => button.props.tooltip).map((button) => [button.text, button.props.icon, button.props.tone, button.props.tooltip])
}

test('the status line says each environment’s state by icon and in words, not by colour alone', async () => {
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'en' })
  assert.deepEqual(chipsOf(panel), [
    ['SBX', 'check', 'success', 'Sandbox: Ready'],
    ['DEV', 'check', 'success', 'Development: Ready'],
    ['STG', 'warning', 'warning', 'Staging: Incomplete'],
    ['PRD', 'remove', 'neutral', 'Production: Not configured']
  ])
  // Every state has an icon of its own.
  assert.equal(new Set(chipsOf(panel).map(([, icon]) => icon)).size, 3)
  // b2c found is said in the setup view, never beside the environments.
  assert.equal(panel.find({ text: /^b2c/ }), null)
  assert.ok(panel.find({ role: 'button', label: 'Refresh' }))
  // A fact leads to the setup view, where it is explained.
  await panel.press({ type: 'Button', text: 'PRD' })
  assert.equal(openView(panel), 'setup')
  panel.unmount()
  panel = await mount(VIEWS, { host: hostAnswering(FOUND), locale: 'es' })
  assert.deepEqual(chipsOf(panel).map(([, , , tooltip]) => tooltip), ['Sandbox: Listo', 'Desarrollo: Listo', 'Staging: Incompleto', 'Producción: Sin configurar'])
  assert.ok(panel.find({ role: 'button', label: 'Actualizar' }))
})

test('with everything ready the status line asks for nothing', async () => {
  panel = await mount(VIEWS, { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.equal(attentionOf(panel), null)
  assert.deepEqual(chipsOf(panel).map(([name, icon]) => `${name} ${icon}`), ['SBX check', 'DEV check', 'STG check', 'PRD check'])
})

test('the status line says what needs attention, by tone, and leads to the setup view', async () => {
  const cases: { status: CoreStatus | Error; en: string; es: string; tone: string }[] = [
    { status: hostError('timeout'), en: 'Setup unreadable', es: 'Configuración ilegible', tone: 'danger' },
    { status: { ...MISSING, b2c: FOUND.b2c, config: 'invalid' }, en: 'dw.json invalid', es: 'dw.json no válido', tone: 'danger' },
    { status: { ...ALL_READY, b2c: MISSING.b2c }, en: 'b2c not found', es: 'b2c no encontrado', tone: 'danger' },
    { status: { ...MISSING, b2c: FOUND.b2c }, en: 'No dw.json', es: 'No hay dw.json', tone: 'warning' },
    { status: FOUND, en: 'Incomplete environment', es: 'Entorno incompleto', tone: 'warning' }
  ]
  for (const { status, en, es, tone } of cases) {
    panel = await mount(VIEWS, { host: hostAnswering(status), locale: 'en' })
    assert.equal(attentionOf(panel), en)
    assert.equal(panel.find({ type: 'Badge', text: en })?.props.tone, tone, en)
    await panel.press({ role: 'button', label: 'Open setup' })
    assert.equal(openView(panel), 'setup', en)
    // The setup view still says it, but does not point at itself.
    assert.ok(panel.find({ type: 'Badge', text: en }), en)
    assert.equal(attentionButton(panel), null, en)
    panel.unmount()
    panel = await mount(VIEWS, { host: hostAnswering(status), locale: 'es' })
    assert.equal(attentionOf(panel), es)
    panel.unmount()
  }
  panel = undefined
})

test('b2c missing shows in the status line with an icon and its state in words', async () => {
  panel = await mount(VIEWS, { host: hostAnswering({ ...ALL_READY, b2c: MISSING.b2c }), locale: 'en' })
  assert.deepEqual(chipsOf(panel).at(-1), ['b2c', 'close', 'danger', 'b2c CLI: Not found'])
  assert.equal(panel.find({ text: /^b2c \d/ }), null)
})

// ---------------------------------------------------------------------------------------------
// What a piece does from its own folder

/**
 * A section as a delivered piece would write it: its own state, its own event, its own body.
 * Its event and request are named `probe.*`, after no piece: a name that starts with the id of
 * a piece belongs to the piece that declares it, with its own payload type, and using it here
 * would break this file the day that piece is delivered (a test in src/core/piece.test.ts
 * keeps them out).
 */
function liveSection(log: string[]): PanelSection {
  const count = atom(0)
  return {
    id: 'sandbox',
    icon: 'cloud',
    title: (locale) => (locale.startsWith('es') ? 'Sandbox y subida' : 'Sandbox and upload'),
    delivered: true,
    hasView: true,
    setup(ctx) {
      log.push(`setup ${ctx.panel.id}`)
      ctx.subscriptions.push(plugin.on('probe.changed', () => set(count, read(count) + 1)))
      ctx.subscriptions.push({ dispose: () => log.push('subscription disposed') })
      return () => log.push('cleanup ran')
    },
    render: () => <Text>{`uploads: ${read(count)}`}</Text>
  }
}

test('a section listens to its own events through its setup, and is disposed with the panel', async () => {
  const log: string[] = []
  panel = await mount(panelOver([liveSection(log)]), { host: hostAnswering(FOUND), locale: 'en', panelId: 'sfcc' })
  assert.deepEqual(log, ['setup sfcc'])
  assert.ok(panel.find({ text: 'uploads: 0' }))
  await panel.post('probe.changed', {})
  await panel.post('probe.changed', {})
  assert.ok(panel.find({ text: 'uploads: 2' }))
  // The panel still hears its own event beside the section's.
  await panel.post('core.changed', { key: 'b2cPath' })
  assert.equal(requestsOf(panel), 2)
  assert.deepEqual(panel.errors, [])
  panel.unmount()
  panel = undefined
  assert.deepEqual(log.slice(1).sort(), ['cleanup ran', 'subscription disposed'])
})

test('a section whose setup throws shows as not started until the panel is reopened', async () => {
  const log: string[] = []
  let fails = true
  const failing: PanelSection = {
    id: 'errors',
    icon: 'warning',
    title: (locale) => (locale.startsWith('es') ? 'Errores' : 'Errors'),
    // It says it is delivered: the panel must not take its word once it has failed to start.
    delivered: true,
    hasView: true,
    setup() {
      if (fails) throw new Error('broken setup')
    },
    render: () => <Text>errors body</Text>
  }
  const module = panelOver([failing, liveSection(log)])
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en' })
  const shown = async () => {
    assert.ok(panel, 'mounted')
    // Its view stays in the bar and says why it is empty; its body is not drawn.
    assert.deepEqual(barOf(panel), ['Errors', 'Sandbox and upload', 'Setup'])
    await pick(panel, 'errors')
    assert.match(panel.summary().join('\n'), /Errors could not start/)
    assert.ok(panel.find({ text: 'Close the panel and open it again.' }))
    assert.equal(panel.find({ text: 'errors body' }), null)
    assert.equal(attentionOf(panel), 'Piece failed')
    // The other section started and draws its body.
    await pick(panel, 'sandbox')
    assert.ok(panel.find({ text: 'uploads: 0' }))
    // The setup view lists it as not started.
    await pick(panel, 'setup')
    assert.equal(panel.findAll({ text: 'Not started' }).length, 1)
    assert.equal(panel.findAll({ text: 'Available' }).length, 1)
  }
  await shown()
  assert.deepEqual(log, ['setup panel'], 'the other section started')
  // Neither asking again nor a change of settings clears it.
  await panel.press({ role: 'button', label: 'Refresh' })
  await shown()
  await panel.post('core.changed', { key: 'b2cPath' })
  await shown()
  assert.equal(requestsOf(panel), 3)
  assert.equal(panel.find({ text: /Something went wrong/ }), null, 'it is not the error of a request')

  // In Spanish.
  panel.unmount()
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'es' })
  assert.match(panel.summary().join('\n'), /Errores no ha podido arrancar/)
  assert.equal(attentionOf(panel), 'Pieza fallida')
  await panel.press({ type: 'Button', text: 'Configuración' })
  assert.equal(panel.findAll({ text: 'No ha arrancado' }).length, 1)
  assert.equal(panel.findAll({ text: 'Disponible' }).length, 1)

  // Opening the panel again starts the section again: once it starts, the error is gone.
  panel.unmount()
  fails = false
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.equal(panel.find({ text: /could not start/ }), null)
  assert.ok(panel.find({ text: 'errors body' }))
  assert.equal(attentionButton(panel), null)
  await pick(panel, 'setup')
  assert.equal(panel.find({ text: 'Not started' }), null)
  assert.equal(panel.findAll({ text: 'Available' }).length, 2)
})

test('a section whose setup throws with no view of its own is still shown as not started', async () => {
  const failing: PanelSection = { ...stub('isml', 'ISML', 'ISML'), hasView: false, setup: () => { throw new Error('broken') } }
  panel = await mount(panelOver([failing]), { host: hostAnswering(ALL_READY), locale: 'en' })
  // The setup view is the whole panel, and says so.
  assert.deepEqual(barOf(panel), [])
  assert.match(panel.summary().join('\n'), /ISML could not start/)
  assert.equal(panel.findAll({ text: 'Not started' }).length, 1)
})

test('which views the bar holds comes from the sections, not from the panel', async () => {
  // A piece delivered with no view, or with a view but not delivered: neither gets a view.
  const module = panelOver([{ ...viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), hasView: false }, stub('errors', 'Errors', 'Errores')])
  panel = await mount(module, { host: hostAnswering(FOUND), locale: 'en' })
  assert.deepEqual(barOf(panel), [])
  assert.deepEqual(pillsBeside(panel, 'Sandbox and upload'), ['Available'])
  assert.equal(panel.findAll({ text: 'Available' }).length, 1)
  assert.equal(panel.find({ text: 'Sandbox and upload body' }), null, 'a piece with no view is never drawn')
})

test('the plugin’s own panel has a view for every delivered piece with one, and no bar without any', async () => {
  // Whatever the pieces are today: delivered or not, with a view or not. Only what the registry
  // says is expected.
  assert.deepEqual(SECTIONS.map((section) => section.id), [...PIECE_IDS])
  const views = SECTIONS.filter((section) => section.delivered && section.hasView)
  for (const locale of ['en', 'es']) {
    panel = await mount(panelModule, { host: hostAnswering(FOUND), locale })
    const setup = locale === 'es' ? 'Configuración' : 'Setup'
    if (views.length === 0) {
      assert.deepEqual(barOf(panel), [], locale)
      assert.ok(panel.find({ type: 'Heading', text: setup }), locale)
    } else {
      assert.deepEqual(barOf(panel), [...views.map((section) => section.title(locale)), setup], locale)
    }
    assert.deepEqual(panel.errors, [], locale)
    assert.deepEqual(panel.warnings, [], locale)
    panel.unmount()
  }
  panel = undefined
})

test('a piece adds check scenarios from its own folder: they are merged under its name, over a ready setup', () => {
  const core = { found: {}, missing: { settings: { b2cPath: 'x' } } }
  const answer = { state: 'watching' }
  const merged = mergeScenarios(core, [
    { id: 'sandbox', opensOwnView: true, scenarios: { sandbox: {}, sandboxWatching: { requests: { 'probe.status': answer }, settings: { b2cPath: 'y' } } } },
    { id: 'errors', opensOwnView: true, scenarios: { errorsNew: { requests: { 'core.status': MISSING } } } },
    { id: 'isml', opensOwnView: false, scenarios: {} }
  ])
  assert.deepEqual(Object.keys(merged), ['found', 'missing', 'sandbox', 'sandboxWatching', 'errorsNew'])
  // Core's scenarios keep what they say, and open the setup view.
  assert.deepEqual(merged.missing, { settings: { b2cPath: 'x' }, persisted: { plugin: { view: 'setup' } } })
  // A piece's scenario is drawn over a ready setup unless it stubs core.status itself.
  const status = merged.sandboxWatching.requests?.['core.status']
  assert.equal(typeof status === 'function' ? status({}) : status, READY_STATUS)
  assert.equal(merged.sandboxWatching.requests?.['probe.status'], answer)
  assert.deepEqual(merged.sandboxWatching.settings, { b2cPath: 'y' })
  assert.equal(merged.errorsNew.requests?.['core.status'], MISSING)

  // Named after another piece, after none, or twice: refused, naming the piece.
  assert.throws(() => mergeScenarios(core, [{ id: 'errors', opensOwnView: true, scenarios: { sandboxBroken: {} } }]), /errors: the scenario "sandboxBroken" must be named errors or errors<Name>/)
  assert.throws(() => mergeScenarios(core, [{ id: 'errors', opensOwnView: true, scenarios: { found: {} } }]), /errors: the scenario "found" must be named/)
  assert.throws(() => mergeScenarios(core, [{ id: 'errors', opensOwnView: true, scenarios: { errorsx: {} } }]), /must be named/)
  assert.throws(() => mergeScenarios({ errorsNew: {} }, [{ id: 'errors', opensOwnView: true, scenarios: { errorsNew: {} } }]), /errors: the scenario "errorsNew" already exists/)
})

test('every scenario names the view it draws: a piece’s its own, core’s the setup view, unless it says otherwise', () => {
  const merged = mergeScenarios({ found: {}, ownView: { persisted: { plugin: { view: 'sandbox', other: 1 } } } }, [
    { id: 'sandbox', opensOwnView: true, scenarios: { sandbox: {}, sandboxSetup: { persisted: { plugin: { view: 'setup' } } } } },
    { id: 'isml', opensOwnView: false, scenarios: { isml: { persisted: { workspace: { kept: true } } } } }
  ])
  assert.deepEqual(Object.fromEntries(Object.entries(merged).map(([name, scenario]) => [name, namedView(scenario)])), {
    found: 'setup',
    ownView: 'sandbox',
    sandbox: 'sandbox',
    sandboxSetup: 'setup',
    isml: 'setup'
  })
  // What a scenario persists besides the view is kept.
  assert.deepEqual(merged.ownView.persisted, { plugin: { view: 'sandbox', other: 1 } })
  assert.deepEqual(merged.isml.persisted, { workspace: { kept: true }, plugin: { view: 'setup' } })
})

/** Mounts a panel module as `orca plugin check` draws a scenario, and returns the view drawn. */
async function viewDrawnBy(module: Parameters<typeof mount>[0], scenario: (typeof CHECKS)[string]): Promise<string | null> {
  const { persisted, theme, events, ...hostOptions } = scenario
  void events
  panel = await mount(module, { host: orcaHost({ capabilities: CAPABILITIES, ...hostOptions }), persisted, theme, locale: 'en' })
  const drawn = openView(panel)
  panel.unmount()
  panel = undefined
  return drawn
}

test('a scenario that names a view it cannot open is caught', async () => {
  // Over VIEWS, a scenario naming a piece that is not delivered draws the setup view instead.
  const [debuggerScenario, errorsScenario] = Object.values(
    mergeScenarios({}, [
      { id: 'debugger', opensOwnView: true, scenarios: { debugger: {} } },
      { id: 'errors', opensOwnView: true, scenarios: { errors: {} } }
    ])
  )
  assert.equal(namedView(debuggerScenario), 'debugger')
  assert.equal(await viewDrawnBy(VIEWS, debuggerScenario), 'setup')
  assert.equal(await viewDrawnBy(VIEWS, errorsScenario), 'errors')
})

/** A delivered section whose view has solid and ghost buttons with no tooltip, as views do. */
function viewWithButtons(id: PanelSection['id'], name: string): PanelSection {
  return {
    ...viewOf(id, name, name),
    render: () => (
      <Section title={name} open onOpenChange={() => undefined}>
        <Text>{`${name} body`}</Text>
        <Actions>
          <Button size="sm" variant="solid">
            Deploy all
          </Button>
          <Button size="sm" variant="ghost">
            Reload
          </Button>
          <Button size="sm" variant="ghost">
            Setup
          </Button>
        </Actions>
      </Section>
    )
  }
}

test('the bar is found by its container, whatever buttons a view draws', async () => {
  const module = panelOver([viewWithButtons('sandbox', 'Sandbox and upload'), viewWithButtons('errors', 'Errors')])
  panel = await mount(module, { host: hostAnswering(ALL_READY), locale: 'en' })
  // The view's own solid and ghost buttons are drawn, and are not taken for the bar.
  assert.equal(panel.findAll({ role: 'button', text: 'Deploy all' }).length, 1)
  assert.deepEqual(barOf(panel), ['Sandbox and upload', 'Errors', 'Setup'])
  assert.equal(openView(panel), 'sandbox')
  // Picking a view presses the bar's button, not the view's one of the same name.
  await pick(panel, 'setup')
  assert.equal(openView(panel), 'setup')
  await pick(panel, 'errors')
  assert.equal(openView(panel), 'errors')
  assert.ok(panel.find({ text: 'Errors body' }))
})

test('over views with buttons, a scenario draws the view it names, and a wrong one is caught', async () => {
  const sections = [viewWithButtons('sandbox', 'Sandbox and upload'), viewWithButtons('errors', 'Errors')]
  const merged = mergeScenarios({ found: {} }, [
    { id: 'sandbox', opensOwnView: opensOwnView(sections, 'sandbox'), scenarios: { sandbox: {} } },
    { id: 'errors', opensOwnView: opensOwnView(sections, 'errors'), scenarios: { errors: {}, errorsOnSandbox: { persisted: { plugin: { view: 'sandbox' } } } } },
    // Names a view no section has: the panel draws the setup view instead.
    { id: 'debugger', opensOwnView: true, scenarios: { debugger: {} } }
  ])
  const drawn: Record<string, string | null> = {}
  for (const [name, scenario] of Object.entries(merged)) drawn[name] = await viewDrawnBy(panelOver(sections), scenario)
  // What the plugin's scenario test compares: every name agrees but the wrong one.
  const wrong = Object.entries(merged).filter(([name, scenario]) => drawn[name] !== namedView(scenario)).map(([name]) => name)
  assert.deepEqual(drawn, { found: 'setup', sandbox: 'sandbox', errors: 'errors', errorsOnSandbox: 'sandbox', debugger: 'setup' })
  assert.deepEqual(wrong, ['debugger'])
})

test('a piece that has scenarios before it is delivered opens and draws the setup view, then its own', async () => {
  // A phase writes its scenarios first and flips `delivered` last: both states must pass.
  for (const delivered of [false, true]) {
    const sections = [{ ...viewOf('sandbox', 'Sandbox', 'Sandbox'), delivered }, viewOf('errors', 'Errors', 'Errores')]
    const merged = mergeScenarios({}, [
      { id: 'sandbox', opensOwnView: opensOwnView(sections, 'sandbox'), scenarios: { sandbox: {}, sandboxBusy: {} } },
      { id: 'errors', opensOwnView: opensOwnView(sections, 'errors'), scenarios: { errors: {} } }
    ])
    const own = delivered ? 'sandbox' : 'setup'
    assert.deepEqual(Object.fromEntries(Object.entries(merged).map(([name, scenario]) => [name, namedView(scenario)])), { sandbox: own, sandboxBusy: own, errors: 'errors' })
    for (const [name, scenario] of Object.entries(merged)) {
      assert.equal(await viewDrawnBy(panelOver(sections), scenario), namedView(scenario), `${name} with sandbox delivered: ${delivered}`)
    }
  }
  // A piece with no view, delivered or not, never opens its own.
  const isml = { ...stub('isml', 'ISML', 'ISML'), delivered: true, hasView: false }
  assert.equal(opensOwnView([isml], 'isml'), false)
  assert.equal(opensOwnView([], 'isml'), false)
})

test('every check scenario of the plugin draws the view it names', async () => {
  for (const [name, scenario] of Object.entries(CHECKS)) {
    const named = namedView(scenario)
    assert.ok(named, `${name} names a view`)
    assert.equal(await viewDrawnBy(panelModule, scenario), named, `${name} draws ${named}`)
  }
})

test('the panel’s checks hold core’s scenarios first, then only scenarios named after a piece', () => {
  const names = Object.keys(CHECKS)
  const core = ['found', 'configured', 'missing', 'invalidConfig', 'settings', 'settingsSuffixes', 'b2cNotFound', 'b2cSlow', 'b2cPathSaved', 'settingsNotKept', 'keptWorkspace', 'uploadingWorkspace', 'selectorPlainKeys', 'selectorPlainNamed', 'selectorEntry', 'selectorNotListed', 'workerTimeout']
  assert.deepEqual(names.slice(0, core.length), core)
  // However many the pieces have added from their folders, each one is a piece's and is drawn
  // over a stubbed setup.
  for (const name of names.slice(core.length)) {
    assert.ok(PIECE_IDS.some((id) => name === id || (name.startsWith(id) && /^[A-Z0-9]/.test(name.slice(id.length)))), name)
    assert.ok(CHECKS[name].requests?.['core.status'], `${name} stubs core.status`)
  }
})

// ---------------------------------------------------------------------------------------------
// The size budget of a view

test('a tree is measured as Orca measures it: 32 bytes and the props as JSON per node, 8 and the length per text', () => {
  // { size: 'sm' } is 13 characters as JSON; the text adds 8 and its 2.
  assert.deepEqual(treeCost(<Text size="sm">ab</Text>), { bytes: 32 + 13 + 8 + 2, nodes: 2 })
  // Children, key and undefined props are not sent; a handler is sent as {"$callback":"<id>"}.
  assert.deepEqual(treeCost(<Button key="k" onPress={() => undefined} tooltip={undefined}>x</Button>), { bytes: 32 + 2 + 40 + 8 + 1, nodes: 2 })
  // A prop's escapes count, as JSON.stringify writes them: a control character takes 6.
  assert.equal(treeCost(<Text tone={'\u0001' as never}>x</Text>).bytes, 32 + JSON.stringify({ tone: '\u0001' }).length + 9)
  assert.equal(JSON.stringify({ tone: '\u0001' }).length, 17)
  // A text child counts as it is, and as a node.
  assert.deepEqual(treeCost(['a', 'bc', null, false]), { bytes: 8 + 1 + 8 + 2, nodes: 2 })
  // The budget is close to Orca's limits and under them.
  assert.ok(VIEW_BUDGET.bytes < ORCA_LIMITS.bytes && VIEW_BUDGET.bytes >= 400 * 1024)
  assert.ok(VIEW_BUDGET.nodes < ORCA_LIMITS.nodes)
})

/** A view of `rows` rows of an ordinary error: a link, a time and a count, as the errors view draws them. */
function rowsView(rows: number, text: string) {
  return Array.from({ length: rows }, (_, i) => (
    <Row key={`r${i}`} justify="between" align="center" gap="sm">
      <Text truncate>{`${i} ${text}`}</Text>
      <Text size="sm" muted>{`${i}×`}</Text>
    </Row>
  ))
}

test('at the edges: an ordinary long view draws; one that would pass the budget, by escapes or by size, does not reach Orca', async () => {
  // 700 rows of 300 ordinary characters: about 350 KiB by Orca's measure. It draws as it is.
  const long: PanelSection = { ...viewOf('errors', 'Errors', 'Errores'), render: () => <Stack gap="xs">{rowsView(700, 'x'.repeat(300))}</Stack> }
  panel = await mount(panelOver([long]), { host: hostAnswering(ALL_READY), locale: 'en' })
  const drawn = treeCost(panel.tree()).bytes
  assert.ok(drawn > 300 * 1024 && drawn < VIEW_BUDGET.bytes, `${drawn} bytes`)
  assert.equal(panel.find({ text: /too large/ }), null)
  assert.deepEqual(panel.errors, [])
  panel.unmount()
  // A tree whose texts are short but whose props hold control characters: each takes 6 bytes as
  // JSON. Counted by raw length it would look small; Orca would refuse it. The guard stops it.
  const escaped: PanelSection = {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => <Tree label="Values" items={Array.from({ length: 230 }, (_, i) => ({ key: `v${i}`, label: `v${i}`, description: '\u0001'.repeat(400) }))} />
  }
  assert.ok(treeCost(escaped.render('en')).bytes > ORCA_LIMITS.bytes)
  panel = await mount(panelOver([escaped]), { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.deepEqual(panel.errors, [], 'Orca refused nothing')
  assert.match(panel.summary().join('\n'), /Errors is too large to draw/)
  assert.ok(treeCost(panel.tree()).bytes < 16 * 1024)
  panel.unmount()
  // Too many nodes, however small, is too large as well.
  const many: PanelSection = { ...viewOf('errors', 'Errors', 'Errores'), render: () => <Stack gap="xs">{Array.from({ length: 5000 }, (_, i) => <Text key={i}>.</Text>)}</Stack> }
  panel = await mount(panelOver([many]), { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.deepEqual(panel.errors, [])
  assert.match(panel.summary().join('\n'), /Errors is too large to draw/)
})

test('a view too large shows its error state with the bar, the status line and the other views still drawn', async () => {
  const big = atom(true)
  const huge: PanelSection = {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => (read(big) ? <Stack gap="xs">{rowsView(3000, 'x'.repeat(200))}</Stack> : <Text>Errors body</Text>)
  }
  panel = await mount(panelOver([viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), huge]), { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'errors' } } })
  assert.deepEqual(panel.errors, [])
  assert.match(panel.summary().join('\n'), /Errors is too large to draw/)
  // A view with no reset of its own can only be tried again.
  assert.ok(panel.find({ text: 'Close what is open in it, or open another view.' }))
  assert.ok(panel.find({ role: 'button', text: 'Try again' }))
  assert.ok(treeCost(panel.tree()).bytes < 32 * 1024, 'what Orca is handed stays small')
  assert.deepEqual(barOf(panel), ['Sandbox and upload', 'Errors', 'Setup'])
  assert.ok(panel.find({ role: 'button', label: 'Refresh' }), 'the status line is there')
  await pick(panel, 'sandbox')
  assert.ok(panel.find({ text: 'Sandbox and upload body' }))
  // Once the view is small again, it draws.
  set(big, false)
  await pick(panel, 'errors')
  assert.ok(panel.find({ text: 'Errors body' }))
  panel.unmount()
  set(big, true)
  panel = await mount(panelOver([huge]), { host: hostAnswering(ALL_READY), locale: 'es' })
  assert.match(panel.summary().join('\n'), /Errores es demasiado grande para dibujarse/)
})

test('a view too large because of what is open in it offers a reset: it closes that, and the view draws again', async () => {
  // What makes it large is kept across opens, as open folders are.
  const open = atom<number>('probeOpen', 3000, { persist: 'plugin' })
  let resets = 0
  const kept: PanelSection = {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => <Stack gap="xs">{rowsView(read(open), 'x'.repeat(200))}</Stack>,
    reset: () => {
      resets++
      set(open, 3)
    }
  }
  panel = await mount(panelOver([kept]), { host: hostAnswering(ALL_READY), locale: 'en' })
  assert.match(panel.summary().join('\n'), /Errors is too large to draw/)
  assert.ok(panel.find({ text: 'Reset it to close what is open in it.' }))
  // Trying again alone would draw the same: the one button resets, then draws again.
  await panel.press({ role: 'button', text: 'Reset view' })
  assert.equal(resets, 1)
  assert.equal(panel.find({ text: /too large/ }), null)
  assert.ok(panel.find({ text: /^2 x/ }))
  assert.equal(panel.persisted.plugin.probeOpen, 3)
  panel.unmount()
  panel = await mount(panelOver([kept]), { host: hostAnswering(ALL_READY), locale: 'es', persisted: { plugin: { probeOpen: 3000 } } })
  assert.ok(panel.find({ role: 'button', text: 'Restablecer vista' }))
})

test('a view that takes too long to draw is not drawn again until it is reset: a slow draw never repeats on each change', async () => {
  // Orca suspends a panel whose answer to its ping takes over 5 s, and the answer waits for a draw.
  // The clock is the panel's own, so the test needs no slow code: each draw of the view costs
  // what `cost` says.
  let clock = 0
  const cost = atom(10)
  const tick = atom(0)
  let draws = 0
  let resets = 0
  const slow: PanelSection = {
    ...viewOf('errors', 'Errors', 'Errores'),
    render: () => {
      draws++
      read(tick)
      clock += read(cost)
      return <Text>Errors body</Text>
    },
    reset: () => {
      resets++
      set(cost, 10)
    }
  }
  const { setup, Panel } = createPanel([viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), slow], { now: () => clock })
  panel = await mount({ setup, default: Panel }, { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'errors' } } })
  assert.ok(panel.find({ text: 'Errors body' }))
  // An ordinary draw, even a slowish one, changes nothing.
  set(cost, SLOW_VIEW_MS - 100)
  set(tick, 1)
  await panel.settled()
  assert.ok(panel.find({ text: 'Errors body' }))
  // One draw past the bound: the view shows its error state, with the bar and the status line.
  set(cost, SLOW_VIEW_MS + 100)
  set(tick, 2)
  await panel.settled()
  assert.match(panel.summary().join('\n'), /Errors took too long to draw/)
  assert.ok(panel.find({ text: 'Reset it to close what is open in it.' }))
  assert.deepEqual(barOf(panel), ['Sandbox and upload', 'Errors', 'Setup'])
  // What changes afterwards draws the error state, never the slow view.
  const before = draws
  for (let i = 3; i < 10; i++) set(tick, i)
  await panel.settled()
  assert.equal(draws, before)
  // Another view draws; coming back still waits for the reset.
  await pick(panel, 'sandbox')
  assert.ok(panel.find({ text: 'Sandbox and upload body' }))
  await pick(panel, 'errors')
  assert.match(panel.summary().join('\n'), /Errors took too long to draw/)
  // The reset closes what made it slow, and the view draws again.
  await panel.press({ role: 'button', text: 'Reset view' })
  assert.equal(resets, 1)
  assert.ok(panel.find({ text: 'Errors body' }))
  panel.unmount()
  panel = await mount({ setup, default: Panel }, { host: hostAnswering(ALL_READY), locale: 'es', persisted: { plugin: { view: 'errors' } } })
  set(cost, SLOW_VIEW_MS + 100)
  set(tick, 1)
  await panel.settled()
  assert.match(panel.summary().join('\n'), /Errores ha tardado demasiado en dibujarse/)
})

// ---------------------------------------------------------------------------------------------
// The sandbox, among the file's configs

/** A worker whose file lists `names` under `configs`, `chosen` the sandbox; each choice is kept. */
function hostChoosing(names: string[], chosen: string | null) {
  const asked: unknown[] = []
  // A name the file no longer lists leaves the sandbox incomplete, as the worker says it.
  const missing = chosen !== null && !names.includes(chosen)
  let current: CoreStatus = { ...FOUND, instances: { ...FOUND.instances, sandbox: missing ? 'incomplete' : 'ready' }, sandbox: { names, chosen } }
  const host = orcaHost({
    capabilities: CAPABILITIES,
    requests: {
      'core.status': () => current,
      'core.chooseSandbox': (input: { name: string | null }) => {
        asked.push({ name: input.name })
        current = { ...current, instances: { ...current.instances, sandbox: 'ready' }, sandbox: { names, chosen: input.name } }
        return current
      }
    }
  })
  return { host, asked }
}

test('the sandbox is chosen in the setup view only when the file lists others, by their names and nothing else of the file', async () => {
  panel = await mount(CORE, { host: hostAnswering(FOUND), locale: 'en' })
  assert.equal(panel.find({ type: 'Select' }), null, 'no other sandbox: no choice')
  panel.unmount()

  const { host, asked } = hostChoosing(['alpha', 'beta'], null)
  panel = await mount(CORE, { host, locale: 'en' })
  assert.ok(panel.find({ type: 'Select', label: 'Sandbox to use' }))
  assert.ok(!panel.summary().join('\n').includes('Sandbox not in dw.json'))
  await panel.select({ type: 'Select', label: 'Sandbox to use' }, 'name:beta')
  assert.deepEqual(asked, [{ name: 'beta' }])
  await panel.select({ type: 'Select', label: 'Sandbox to use' }, 'keys')
  assert.deepEqual(asked, [{ name: 'beta' }, { name: null }])
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.refusals, [])
})

test('a sandbox chosen that the file no longer lists is said, with one button back to the plain keys, in both languages', async () => {
  for (const [locale, title, reason, button] of [
    ['en', 'Sandbox not in dw.json', 'Not in dw.json any more', 'Use dw.json keys'],
    ['es', 'El sandbox ya no está en dw.json', 'Ya no está en dw.json', 'Usar claves de dw.json']
  ] as const) {
    const { host, asked } = hostChoosing(['alpha', 'beta'], 'gamma')
    panel = await mount(CORE, { host, locale })
    assert.ok(panel.summary().join('\n').includes(title), `${locale}: the notice`)
    assert.equal(reasonOf(panel, 'Sandbox'), reason, `${locale}: the sandbox row says why`)
    await panel.press({ type: 'Button', text: button })
    assert.deepEqual(asked, [{ name: null }])
    assert.ok(!panel.summary().join('\n').includes(title), `${locale}: the answer is drawn`)
    panel.unmount()
  }
})

test('the core scenarios of the sandbox choice draw the setup view with the choice', async () => {
  for (const name of ['selectorPlainKeys', 'selectorEntry', 'selectorNotListed']) {
    const status = (CHECKS[name].requests?.['core.status'] as () => CoreStatus)()
    assert.deepEqual(status.sandbox?.names, ['alpha', 'beta'], name)
  }
  assert.equal((CHECKS.selectorEntry.requests?.['core.status'] as () => CoreStatus)().sandbox?.chosen, 'beta')
  assert.equal((CHECKS.selectorNotListed.requests?.['core.status'] as () => CoreStatus)().instances.sandbox, 'incomplete')
})

test('a name no longer listed, of the longest a file may hold, still fits two lines at 300 px in both languages', () => {
  const longest = 'n'.repeat(64)
  for (const locale of ['en', 'es']) {
    const label = panelModule.sandboxNotListedLabel(locale, longest)
    assert.ok(label.length <= 76, `${locale}: ${label.length} characters`)
    assert.ok(label.startsWith('nnnn') && label.includes('…'), label)
  }
  // A short name is shown whole.
  assert.equal(panelModule.sandboxNotListedLabel('en', 'gamma'), 'gamma (not listed)')
})

test('review fault 4: a choice the worker refuses as made for another file shows the setup as it is, with no error', async () => {
  let file = 'token-of-shop'
  // The other file's choice, as the worker answers with it.
  let chosen: string | null = null
  const host = orcaHost({
    capabilities: CAPABILITIES,
    requests: {
      'core.status': () => ({ ...FOUND, sandbox: { names: ['alpha', 'beta'], chosen, file } }),
      // A refusal as the bridged worker answers it, which Orca passes to the panel as a value.
      'core.chooseSandbox': (input: { name: string | null; file: string }) => {
        if (input.file !== file) return refusedAnswer('sandbox_file_changed') as never
        chosen = input.name
        return { ...FOUND, sandbox: { names: ['alpha', 'beta'], chosen, file } }
      }
    }
  })
  panel = await mount(CORE, { host, locale: 'en' })
  // The workspace worked on changed since the names were shown; its file has beta chosen.
  file = 'token-of-fix'
  chosen = 'beta'
  await panel.select({ type: 'Select', label: 'Sandbox to use' }, 'name:alpha')
  const sent = host.calls.filter((call) => call.method === 'plugin.request' && (call.params as { name?: string }).name === 'core.chooseSandbox')
  assert.deepEqual((sent[0].params as { input: unknown }).input, { name: 'alpha', file: 'token-of-shop' })
  assert.equal(panel.find({ type: 'Select', label: 'Sandbox to use' })?.props.value, 'name:beta', 'the choice as it is in the file now worked on')
  assert.ok(!panel.summary().join('\n').includes('Something went wrong'))
  // Now with the fix's token: chosen.
  await panel.select({ type: 'Select', label: 'Sandbox to use' }, 'name:alpha')
  assert.deepEqual((host.calls.filter((call) => call.method === 'plugin.request' && (call.params as { name?: string }).name === 'core.chooseSandbox').at(-1)?.params as { input: unknown }).input, { name: 'alpha', file: 'token-of-fix' })
})

test('review round 3: a name the file no longer lists, refused, says so and shows the setup as it is', async () => {
  let names = ['alpha', 'beta']
  const host = orcaHost({
    capabilities: CAPABILITIES,
    requests: {
      'core.status': () => ({ ...FOUND, sandbox: { names, chosen: null, file: 'token' } }),
      'core.chooseSandbox': () => refusedAnswer('sandbox_not_found') as never
    }
  })
  panel = await mount(CORE, { host, locale: 'en' })
  // beta left the file since its names were shown.
  names = ['alpha']
  await panel.select({ type: 'Select', label: 'Sandbox to use' }, 'name:beta')
  // The setup is read again: beta is no longer offered.
  const offered = (panel.find({ type: 'Select', label: 'Sandbox to use' })?.props.options as { value: string }[] | undefined)?.map((option) => option.value)
  assert.deepEqual(offered, ['keys', 'name:alpha'])
  assert.ok(panel.find({ text: 'The sandbox chosen is no longer in dw.json.' }), panel.summary().join(' | '))
  assert.equal(panel.find({ type: 'Select', label: 'Sandbox to use' })?.props.value, 'keys')
})

test('the plain keys’ sandbox shows the name the file gives it; one equal to an entry’s is told apart; both languages fit', async () => {
  // Named: the name, in place of dw.json keys; the not-listed notice goes back to it by name.
  const named = orcaHost({ capabilities: CAPABILITIES, requests: { 'core.status': () => ({ ...FOUND, instances: { ...FOUND.instances, sandbox: 'incomplete' }, sandbox: { names: ['alpha', 'beta'], chosen: 'gamma', file: 't', plain: 'garden' } }) } })
  panel = await mount(CORE, { host: named, locale: 'en' })
  const offered = () => (panel?.find({ type: 'Select' })?.props.options as { value: string; label: string }[]).map((option) => `${option.value}=${option.label}`)
  assert.deepEqual(offered().slice(0, 3), ['keys=garden', 'name:alpha=alpha', 'name:beta=beta'])
  assert.ok(panel.find({ type: 'Button', text: 'Use garden' }))
  panel.unmount()
  // The same name as an entry: both offered, told apart, each its own value.
  const same = orcaHost({ capabilities: CAPABILITIES, requests: { 'core.status': () => ({ ...FOUND, sandbox: { names: ['alpha', 'beta'], chosen: null, file: 't', plain: 'alpha' } }) } })
  panel = await mount(CORE, { host: same, locale: 'en' })
  assert.deepEqual(offered(), ['keys=alpha (dw.json keys)', 'name:alpha=alpha', 'name:beta=beta'])
  panel.unmount()
  // None: dw.json keys, as before.
  panel = await mount(CORE, { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'core.status': () => ({ ...FOUND, sandbox: { names: ['alpha'], chosen: null, file: 't', plain: null } }) } }), locale: 'es' })
  assert.deepEqual(offered()[0], 'keys=Claves de dw.json')
  // The longest names a file may hold fit two lines at 300 px in both languages.
  const longest = 'n'.repeat(64)
  for (const locale of ['en', 'es']) {
    assert.ok(panelModule.sandboxPlainLabel(locale, longest, [longest]).length <= 76, locale)
    assert.equal(panelModule.sandboxPlainLabel(locale, longest, []), longest)
  }
})

test('review round 5: the button back to the plain keys is a label of 24 characters at most, the longest name in both languages', () => {
  const longest = 'n'.repeat(64)
  for (const locale of ['en', 'es']) {
    const label = panelModule.sandboxUseLabel(locale, longest)
    assert.ok(label.length <= panelModule.LABEL_MAX_CHARS, `${locale}: ${label}`)
    assert.ok(panelModule.sandboxUseLabel(locale, null).length <= panelModule.LABEL_MAX_CHARS)
  }
  assert.equal(panelModule.sandboxUseLabel('en', longest), 'Use dw.json keys')
  assert.equal(panelModule.sandboxUseLabel('es', longest), 'Usar claves de dw.json')
  // A short name keeps its words.
  assert.equal(panelModule.sandboxUseLabel('en', 'garden'), 'Use garden')
  assert.equal(panelModule.sandboxUseLabel('es', 'garden'), 'Usar garden')
})

// ---------------------------------------------------------------------------------------------
// The plugin's own settings, in the setup view

const { b2cPath: _machinePath, ...DEFAULT_VALUES } = DEFAULT_SETTINGS
const SETTINGS: NonNullable<CoreStatus['settings']> = { values: DEFAULT_VALUES, kept: true, token: 'token-shop', b2cPath: '' }

/**
 * A worker that keeps each setting set, or refuses it with `refuse(key, value)`'s code, as the
 * bridge carries a refusal (src/core/refusal.ts). `status` is the setup it starts from.
 */
function hostSetting(status: CoreStatus, refuse: (key: string, value: unknown) => string | null = () => null) {
  const sent: { key: string; value: unknown }[] = []
  const tokens: (string | undefined)[] = []
  let current = status
  const host = orcaHost({
    capabilities: CAPABILITIES,
    requests: {
      'core.status': () => current,
      'core.setSetting': (input: { key: string; value: unknown; token?: string }) => {
        sent.push({ key: input.key, value: input.value })
        tokens.push(input.token)
        const code = refuse(input.key, input.value)
        if (code) return refusedAnswer(code) as never
        const own = current.settings ?? SETTINGS
        current =
          input.key === 'b2cPath'
            ? { ...current, b2c: { found: input.value !== '', version: input.value !== '' ? '9.8.7' : null }, settings: { ...own, b2cPath: String(input.value) } }
            : { ...current, settings: { ...own, values: { ...own.values, [input.key]: input.value } } }
        return current
      }
    }
  })
  return { host, sent, tokens }
}

const sentOf = (target: TestPanel) => target.host.calls.filter((call) => call.method === 'plugin.request' && (call.params as { name?: string }).name === 'core.setSetting')

test('the settings as they come: a control that fits each, with today’s defaults, the suffixes folded away', async () => {
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale: 'en' })
  assert.equal(panel.find({ type: 'Select', label: 'Read errors' })?.props.value, '0')
  const options = panel.find({ type: 'Select', label: 'Read errors' })?.props.options as { value: string; label: string }[]
  assert.deepEqual(options.map((option) => [option.value, option.label]), [
    ['0', 'Only when asked'],
    ['5', '5 minutes'],
    ['15', '15 minutes'],
    ['30', '30 minutes'],
    ['60', '60 minutes']
  ])
  const checked = (label: string) => panel?.find({ type: 'Checkbox', label })?.props.checked
  assert.deepEqual(
    ['System errors', 'Custom errors', 'Fatal', 'Custom fatal', 'Named loggers'].map(checked),
    [true, true, false, false, false]
  )
  const reads = panel.find({ type: 'Select', label: 'Read metadata' })
  assert.equal(reads?.props.value, 'read')
  assert.deepEqual((reads?.props.options as { value: string; label: string }[]).map((option) => [option.value, option.label]), [
    ['read', 'Read'],
    ['skip', 'Do not read']
  ])
  assert.equal(panel.find({ type: 'Input', label: 'Metadata location' })?.props.value, 'origin/data/metadata')
  // Folded: the suffixes are under a title, not drawn.
  assert.equal(panel.find({ type: 'Collapsible', label: 'Key suffixes' })?.props.open, false)
  // b2c is found and no path is set: no field for it.
  assert.equal(panel.find({ type: 'Input', label: 'b2c path' }), null)
  // Nothing is sent by drawing.
  assert.equal(sentOf(panel).length, 0)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  assert.deepEqual(panel.refusals, [])
})

test('the folded key suffixes open to three fields, and the open state is kept', async () => {
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale: 'en' })
  await panel.toggle({ type: 'Collapsible', label: 'Key suffixes' })
  assert.equal(panel.persisted.plugin.setupSuffixesOpen, true)
  assert.deepEqual(
    ['Development', 'Staging', 'Production'].map((label) => panel?.find({ type: 'Input', label })?.props.value),
    ['-dev', '-stg', '-prd']
  )
  panel.unmount()
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale: 'es', persisted: { plugin: { setupSuffixesOpen: true } } })
  assert.equal(panel.find({ type: 'Collapsible', label: 'Sufijos de las claves' })?.props.open, true)
  assert.equal(panel.find({ type: 'Input', label: 'Desarrollo' })?.props.value, '-dev')
})

test('a text field keeps its value on Enter or Save, never on each key', async () => {
  const { host, sent } = hostSetting({ ...ALL_READY, settings: SETTINGS })
  panel = await mount(CORE, { host, locale: 'en' })
  const field = { type: 'Input', label: 'Metadata location' }
  await panel.type(field, 'origin/dev', { replace: true })
  assert.deepEqual(sent, [], 'typing sends nothing')
  assert.equal(panel.find(field)?.props.value, 'origin/dev')
  await panel.submit(field)
  assert.deepEqual(sent, [{ key: 'metadataRef', value: 'origin/dev' }])
  assert.equal(panel.find(field)?.props.value, 'origin/dev')
  // The button beside the field does the same; it is off while nothing differs from the value kept.
  const save = () => panel?.findAll({ type: 'Button', text: 'Save' })[0]
  assert.equal(save()?.disabled, true)
  await panel.type(field, 'origin/qa', { replace: true })
  assert.equal(save()?.disabled, false)
  await panel.press({ type: 'Button', text: 'Save' })
  assert.deepEqual(sent.at(-1), { key: 'metadataRef', value: 'origin/qa' })
  assert.deepEqual(panel.errors, [])
})

test('a refused value leaves the control on the value kept, and says why under it, in both languages', async () => {
  for (const [locale, words] of [
    ['en', 'Not a git ref git can be given: letters, digits, / . _ -'],
    ['es', 'No es una ref válida para git: letras, dígitos, / . _ -']
  ] as const) {
    const { host, sent } = hostSetting({ ...ALL_READY, settings: SETTINGS }, (key) => (key === 'metadataRef' ? 'ref_invalid' : key === 'errorsInterval' ? 'interval_invalid' : null))
    panel = await mount(CORE, { host, locale })
    const field = { type: 'Input', label: locale === 'es' ? 'Ubicación de metadatos' : 'Metadata location' }
    await panel.type(field, 'no good', { replace: true, submit: true })
    assert.deepEqual(sent, [{ key: 'metadataRef', value: 'no good' }])
    assert.equal(panel.find(field)?.props.value, 'origin/data/metadata', 'back on the value kept')
    assert.equal(refusalUnder(panel, field.label), words)
    // A choice refused goes back too, its refusal said in one line under it.
    await panel.select({ type: 'Select', label: locale === 'es' ? 'Leer errores' : 'Read errors' }, '5')
    assert.equal(panel.find({ type: 'Select' })?.props.value, '0')
    assert.equal(refusalUnder(panel, locale === 'es' ? 'Leer errores' : 'Read errors'), locale === 'es' ? 'Ese intervalo no se ofrece.' : 'That interval is not offered.')
    assert.deepEqual(panel.errors, [])
    panel.unmount()
  }
  panel = undefined
})

test('the log files are checkboxes; Do not read turns the metadata ref off and keeps the ref', async () => {
  const { host, sent } = hostSetting({ ...ALL_READY, settings: SETTINGS })
  panel = await mount(CORE, { host, locale: 'en' })
  await panel.toggle({ type: 'Checkbox', label: 'Named loggers' })
  assert.deepEqual(sent.at(-1), { key: 'errorsFilter', value: ['error', 'customerror', 'custom-'] })
  await panel.toggle({ type: 'Checkbox', label: 'System errors' })
  assert.deepEqual(sent.at(-1), { key: 'errorsFilter', value: ['customerror', 'custom-'] })
  await panel.select({ type: 'Select', label: 'Read metadata' }, 'skip')
  assert.deepEqual(sent.at(-1), { key: 'readMetadataRef', value: false })
  assert.equal(panel.find({ type: 'Select', label: 'Read metadata' })?.props.value, 'skip')
  assert.equal(panel.find({ type: 'Input', label: 'Metadata location' })?.props.value, 'origin/data/metadata', 'the ref is kept while not read')
  // Choosing what is already chosen sends nothing.
  const count = sent.length
  await panel.select({ type: 'Select', label: 'Read metadata' }, 'skip')
  assert.equal(sent.length, count)
  await panel.select({ type: 'Select', label: 'Read metadata' }, 'read')
  assert.deepEqual(sent.at(-1), { key: 'readMetadataRef', value: true })
  await panel.select({ type: 'Select', label: 'Read errors' }, '30')
  assert.deepEqual(sent.at(-1), { key: 'errorsInterval', value: 30 })
  assert.deepEqual(panel.errors, [])
})

test('b2c not found: a field for its path, empty and with no example path; the path saved shows in it with ~, and emptied goes back to PATH', async () => {
  const status: CoreStatus = { ...ALL_READY, b2c: { found: false, version: null, reason: 'b2c_not_found' }, settings: SETTINGS }
  const { host, sent } = hostSetting(status, (key, value) => (key === 'b2cPath' && String(value).includes('bad') ? 'b2c_path_invalid' : null))
  panel = await mount(CORE, { host, locale: 'en' })
  const field = { type: 'Input', label: 'b2c path' }
  assert.equal(panel.find(field)?.props.value, '', 'it starts empty')
  assert.equal(panel.find(field)?.props.placeholder, undefined, 'no example path')
  await panel.type(field, '~/tools/b2c', { submit: true })
  assert.deepEqual(sent, [{ key: 'b2cPath', value: '~/tools/b2c' }])
  assert.ok(panel.find({ text: 'Found, version 9.8.7' }))
  assert.equal(panel.find(field)?.props.value, '~/tools/b2c', 'the path the person saved, editable in its field')
  // Refused: why, by its code; the field back on the path saved, nothing of the value echoed.
  await panel.type(field, '/opt/bad\tpath', { replace: true, submit: true })
  assert.equal(refusalUnder(panel, 'b2c path'), 'That path is too long or holds a control character.')
  assert.equal(panel.find(field)?.props.value, '~/tools/b2c')
  assert.ok(!JSON.stringify(panel.tree()).includes('bad'), 'the refusal does not echo the value')
  // Emptied and saved: back to b2c on PATH.
  await panel.type(field, '', { replace: true })
  await panel.press({ type: 'Button', text: 'Save' })
  assert.deepEqual(sent.at(-1), { key: 'b2cPath', value: '' })
  panel.unmount()
  panel = await mount(CORE, { host: hostSetting({ ...status, b2c: FOUND.b2c }).host, locale: 'es' })
  assert.equal(panel.find({ type: 'Input', label: 'Ruta de b2c' }), null, 'found on PATH with no path set: no setting')
})

test('b2c slow to answer is said as such, never as missing: no path field, a way to check again, in both languages', async () => {
  const slow: CoreStatus = { ...ALL_READY, b2c: { found: false, version: null, reason: 'b2c_timeout' }, settings: SETTINGS }
  const expected = {
    en: { state: 'Slow to answer', title: 'b2c is slow to answer', detail: 'It did not print its version in time. The machine may be busy.', attention: 'b2c slow', chip: 'b2c CLI: Slow to answer', recheck: 'Check again', path: 'b2c path' },
    es: { state: 'Tarda en responder', title: 'b2c tarda en responder', detail: 'No ha mostrado su versión a tiempo. El equipo puede estar ocupado.', attention: 'b2c lento', chip: 'CLI b2c: Tarda en responder', recheck: 'Comprobar', path: 'Ruta de b2c' }
  } as const
  for (const locale of ['en', 'es'] as const) {
    const words = expected[locale]
    const host = hostSetting(slow).host
    panel = await mount(VIEWS, { host, locale })
    // The status line: its own chip, with a warning, and an attention badge that is not "not found".
    assert.deepEqual(chipsOf(panel).at(-1), ['b2c', 'warning', 'warning', words.chip], locale)
    assert.equal(panel.find({ type: 'Badge', text: words.attention })?.props.tone, 'warning', locale)
    assert.equal(panel.find({ text: /not found|no encontrado/ }), null, locale)
    await panel.press({ role: 'button', label: /^(Open setup|Abrir configuración)$/ })
    assert.ok(panel.find({ type: 'Badge', text: words.state }), locale)
    assert.equal(panel.find({ type: 'Callout' })?.props.title, words.title, locale)
    assert.ok(panel.find({ text: words.detail }), locale)
    for (const text of [words.state, words.title, words.detail, words.attention, words.chip]) assert.ok(text.length <= NOTICE_MAX_CHARS, `${locale}: ${text}`)
    assert.ok(words.state.length <= LABEL_MAX_CHARS)
    assert.equal(panel.find({ type: 'Input', label: words.path }), null, 'slow is no reason to offer the path')
    // Checking again reads the version again.
    const before = host.calls.length
    await panel.press({ type: 'Button', text: words.recheck })
    const asked = host.calls.slice(before).filter((call) => call.method === 'plugin.request').map((call) => (call.params as { input: unknown }).input)
    assert.ok(asked.some((input) => (input as { recheck?: boolean }).recheck === true), locale)
    panel.unmount()
  }
  // With a path set, its field stays, so it can be cleared.
  panel = await mount(CORE, { host: hostSetting({ ...slow, settings: { ...SETTINGS, b2cPath: '~/tools/b2c' } }).host, locale: 'en' })
  assert.equal(panel.find({ type: 'Input', label: 'b2c path' })?.props.value, '~/tools/b2c')
})

test('b2c still being read is said as checking: no chip, no attention, no notice', async () => {
  for (const [locale, words] of [
    ['en', 'Checking…'],
    ['es', 'Comprobando…']
  ] as const) {
    panel = await mount(VIEWS, { host: hostAnswering({ ...ALL_READY, b2c: { found: false, version: null, checking: true } }), locale })
    assert.equal(attentionOf(panel), null, locale)
    assert.equal(chipsOf(panel).length, 4, 'the environments only')
    panel.unmount()
    panel = await mount(CORE, { host: hostAnswering({ ...ALL_READY, b2c: { found: false, version: null, checking: true }, settings: SETTINGS }), locale })
    assert.ok(panel.find({ type: 'Badge', text: words }), locale)
    assert.equal(panel.findAll({ type: 'Callout' }).length, 0, locale)
    assert.equal(panel.find({ type: 'Input', label: /b2c/ }), null, locale)
    panel.unmount()
  }
  panel = undefined
})

test('the setup view reads plainly: its sections, and one label per control, in both languages', async () => {
  const words = {
    en: { sections: ['Workspace', 'Environments (4)', 'Key suffixes', 'b2c CLI', 'Errors', 'Analysis'], every: 'Read errors', files: 'Log files', read: 'Read metadata', options: ['Read', 'Do not read'], where: 'Metadata location', option: '15 minutes' },
    es: { sections: ['Workspace', 'Entornos (4)', 'Sufijos de las claves', 'CLI b2c', 'Errores', 'Análisis'], every: 'Leer errores', files: 'Ficheros de log', read: 'Leer metadatos', options: ['Leer', 'No leer'], where: 'Ubicación de metadatos', option: '15 minutos' }
  } as const
  for (const locale of ['en', 'es'] as const) {
    const { sections, every, files, read: readLabel, options: readOptions, where, option } = words[locale]
    panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale })
    for (const title of sections) assert.ok(panel.find({ type: 'Collapsible', label: title }), `${locale}: ${title}`)
    // The interval: one label beside it on its line, small and muted under the section's title; the select's
    // own is hidden.
    const select = panel.find({ type: 'Select', label: every })
    assert.equal(select?.props.labelHidden, true, locale)
    for (const label of [every, files, readLabel, where]) {
      const shown = panel.find({ type: 'Text', text: label })
      assert.deepEqual([shown?.props.size, shown?.props.muted], ['sm', true], `${locale}: ${label}`)
    }
    assert.equal(panel.find({ type: 'Field' }), null, `${locale}: no label as heavy as a section's title`)
    assert.ok((select?.props.options as { label: string }[]).some((item) => item.label === option), locale)
    // The metadata ref: a choice under its label, as the interval (Orca's switch always draws its
    // own label, heavy and bright), its own label hidden; no switch. Then a field on one line with
    // its label and Save.
    const reads = panel.find({ type: 'Select', label: readLabel })
    assert.equal(reads?.props.labelHidden, true, locale)
    assert.deepEqual((reads?.props.options as { label: string }[]).map((item) => item.label), [...readOptions], locale)
    assert.equal(panel.find({ type: 'Switch' }), null, locale)
    const input = panel.find({ type: 'Input', label: where })
    const line = fieldLine(panel.find({ type: 'Text', text: where })!.path)
    assert.ok(input?.path.startsWith(`${line}/`), `${locale}: the field beside its label`)
    assert.ok(panel.findAll({ type: 'Button' }).some((button) => button.path.startsWith(`${line}/`)), `${locale}: Save beside it`)
    assert.deepEqual(panel.errors, [])
    assert.deepEqual(panel.refusals, [])
    panel.unmount()
  }
  panel = undefined
})

test('a row’s name and state, and a field’s label, wrap when narrow and are never cut, in both languages', async () => {
  // Every state an environment can be in, a piece that did not start, and the b2c path's field.
  const status: CoreStatus = {
    ...FOUND,
    b2c: { found: false, version: null, reason: 'b2c_not_found' },
    instances: { sandbox: 'ready', development: 'incomplete', staging: 'absent', production: 'incomplete' },
    settings: SETTINGS
  }
  for (const locale of ['en', 'es'] as const) {
    const notStarted: PanelSection = { ...stub('errors', 'Errors', 'Errores'), hasView: false, setup: () => { throw new Error('broken') } }
    panel = await mount(panelOver([viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'), notStarted]), {
      host: hostSetting(status).host,
      locale,
      persisted: { plugin: { view: 'setup', setupSuffixesOpen: true } }
    })
    const rows = locale === 'es' ? ['Sandbox', 'Desarrollo', 'Staging', 'Producción', 'Sandbox y subida', 'Errores'] : ['Sandbox', 'Development', 'Staging', 'Production', 'Sandbox and upload', 'Errors']
    for (const name of rows) {
      const title = rowOf(panel, name)
      assert.ok(title, `${locale}: ${name}`)
      assert.notEqual(title.props.truncate, true, `${locale}: ${name} is never cut`)
      const linePath = titleLine(title.path)
      const drawnRows = panel.findAll({ type: 'Row' })
      const lineDrawn = drawnRows.find((row) => row.path === linePath)
      assert.equal(lineDrawn?.props.wrap, true, `${locale}: ${name}'s line wraps, its state going under it`)
      assert.equal(pillsBeside(panel, name).length, 1, `${locale}: ${name} has its state on its line`)
    }
    for (const badge of panel.findAll({ type: 'Badge' })) assert.notEqual(badge.props.truncate, true)
    // An environment's row leads with nothing: its state is said once, by its pill, never by a mark
    // with no words beside it.
    assert.ok(panel.findAll({ type: 'Badge' }).every((badge) => badge.text !== ''), `${locale}: no mark without words`)
    const labels = locale === 'es' ? ['Desarrollo', 'Staging', 'Producción', 'Ubicación de metadatos', 'Ruta de b2c'] : ['Development', 'Staging', 'Production', 'Metadata location', 'b2c path']
    for (const label of labels) {
      const input = panel.find({ type: 'Input', label })
      assert.ok(input, `${locale}: the field ${label}`)
      const shown = panel.findAll({ type: 'Text', text: label }).find((item) => input.path.startsWith(`${fieldLine(item.path)}/`))
      assert.ok(shown, `${locale}: ${label} beside its field`)
      assert.notEqual(shown.props.truncate, true, `${locale}: ${label} is never cut`)
    }
    assert.deepEqual(panel.refusals, [])
    panel.unmount()
  }
  panel = undefined
})

test('every control on one line of the setup view shares one label column, as wide as the longest of their labels in the language drawn', async () => {
  const status: CoreStatus = { ...ALL_READY, b2c: { found: false, version: null, reason: 'b2c_not_found' }, settings: SETTINGS }
  const words = {
    en: { suffixes: ['Development', 'Staging', 'Production'], every: 'Read errors', files: 'Log files', read: 'Read metadata', where: 'Metadata location', path: 'b2c path' },
    es: { suffixes: ['Desarrollo', 'Staging', 'Producción'], every: 'Leer errores', files: 'Ficheros de log', read: 'Leer metadatos', where: 'Ubicación de metadatos', path: 'Ruta de b2c' }
  } as const
  for (const locale of ['en', 'es'] as const) {
    const { suffixes, every, files, read: readLabel, where, path } = words[locale]
    panel = await mount(CORE, { host: hostSetting(status).host, locale, persisted: { plugin: { view: 'setup', setupSuffixesOpen: true } } })
    // The label of a control, found as the one whose line holds that control.
    const labelOf = (label: string, type: 'Input' | 'Select') => {
      const control = panel!.find({ type, label })
      assert.ok(control, `${locale}: the ${type} ${label}`)
      const shown = panel!.findAll({ type: 'Text', text: label }).find((item) => control.path.startsWith(`${fieldLine(item.path)}/`))
      assert.ok(shown, `${locale}: ${label} on one line with its ${type}`)
      return shown
    }
    const columnOfControl = (label: string, type: 'Input' | 'Select') => columnOf(panel!, labelOf(label, type))
    // One column down the whole view: the suffixes, Read errors, Read metadata, Metadata location
    // and the b2c path all start at one place, the longest label's (at the cap, in both languages).
    const one = labelColumnWidth([...suffixes, every, readLabel, where, path])
    assert.equal(one, LABEL_COLUMN_MAX_PX, locale)
    const columns = [...suffixes.map((label) => columnOfControl(label, 'Input')), columnOfControl(every, 'Select'), columnOfControl(readLabel, 'Select'), columnOfControl(where, 'Input'), columnOfControl(path, 'Input')]
    assert.deepEqual(columns, columns.map(() => one), locale)
    // Log files keeps its label above its checkboxes.
    const filesLabel = panel.find({ type: 'Text', text: files })
    assert.ok(filesLabel)
    assert.equal(columnOf(panel, filesLabel), undefined, `${locale}: ${files} above its checkboxes`)
    // The column's box grows no wider than the cap, so a label past it wraps at its spaces.
    const boxes = panel.findAll({ type: 'Box' }).filter((box) => box.props.minWidth === one)
    assert.equal(boxes.length, 7, locale)
    for (const box of boxes) assert.equal(box.props.maxWidth, LABEL_COLUMN_MAX_PX, locale)
    // Every label in the column fits it on its estimate, or is one of several words past the cap,
    // which wraps at its spaces: either way its longest word fits, so no word can break.
    const columned = panel.findAll({ type: 'Text' }).filter((item) => columnOf(panel!, item) !== undefined)
    assert.equal(columned.length, 7, locale)
    for (const label of columned) {
      const room = (columnOf(panel, label) as number) - LABEL_GAP_PX
      assert.ok(labelTextWidth(longestWord(label.text)) <= room, `${locale}: the longest word of ${label.text} fits`)
      assert.ok(labelTextWidth([...label.text].length) <= room || /\s/.test(label.text), `${locale}: ${label.text} fits, or wraps at a space`)
    }
    assert.deepEqual(panel.warnings, [])
    panel.unmount()
  }
  panel = undefined
})

test('a section of the setup view folds, and stays folded the next time the panel opens', async () => {
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale: 'en' })
  assert.ok(panel.find({ type: 'Select', label: 'Read metadata' }))
  await panel.toggle({ type: 'Collapsible', label: 'Analysis' })
  assert.equal(panel.find({ type: 'Collapsible', label: 'Analysis' })?.props.open, false)
  assert.equal(panel.find({ type: 'Select', label: 'Read metadata' }), null, 'folded away')
  assert.deepEqual(panel.persisted.plugin.setupFolded, { analysis: true })
  panel.unmount()
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: SETTINGS }).host, locale: 'en', persisted: { plugin: { setupFolded: { analysis: true } } } })
  assert.equal(panel.find({ type: 'Collapsible', label: 'Analysis' })?.props.open, false)
  // The others are open.
  assert.ok(panel.find({ type: 'Collapsible', label: 'Errors' })?.props.open)
  await panel.toggle({ type: 'Collapsible', label: 'Analysis' })
  assert.ok(panel.find({ type: 'Select', label: 'Read metadata' }))
})

test('the scenarios draw no example path: b2c not found draws its field empty, and a saved path is a plain fixture', async () => {
  assert.ok(!JSON.stringify(CHECKS).includes('does-not-exist'), 'no scenario holds a path that looks real')
  assert.equal(CHECKS.wrongPath, undefined)
  for (const [name, value] of [
    ['b2cNotFound', ''],
    ['b2cPathSaved', '~/invented-fixture/b2c']
  ] as const) {
    const answer = (CHECKS[name].requests?.['core.status'] as () => CoreStatus)()
    panel = await mount(CORE, { host: hostSetting(answer).host, locale: 'en' })
    assert.equal(panel.find({ type: 'Input', label: 'b2c path' })?.props.value, value, name)
    assert.equal(panel.find({ type: 'Input', label: 'b2c path' })?.props.placeholder, undefined, name)
    panel.unmount()
  }
  panel = undefined
})

test('with no project and no dw.json, the settings say they are not kept, and cannot be changed', async () => {
  panel = await mount(CORE, { host: hostSetting({ ...ALL_READY, settings: { ...SETTINGS, kept: false } }).host, locale: 'en' })
  assert.ok(panel.find({ text: 'No project or dw.json: these values are not kept.' }))
  for (const query of [
    { type: 'Input', label: 'Metadata location' },
    { type: 'Select', label: 'Read errors' },
    { type: 'Checkbox', label: 'System errors' },
    { type: 'Select', label: 'Read metadata' }
  ]) {
    assert.equal(panel.find(query)?.disabled, true, query.label)
  }
  assert.deepEqual(panel.errors, [])
})

test('the setup view with every setting shown stays far within its budget', async () => {
  const status: CoreStatus = {
    ...ALL_READY,
    b2c: { found: false, version: null, reason: 'b2c_not_found' },
    workspace: { name: 'garden-shop', reason: 'focused' },
    sandbox: { names: ['alpha', 'beta'], chosen: null, plain: 'garden' },
    settings: { ...SETTINGS, b2cPath: '~/tools/b2c' }
  }
  panel = await mount(CORE, { host: hostSetting(status).host, locale: 'es', persisted: { plugin: { setupSuffixesOpen: true } } })
  const cost = treeCost(panel.tree())
  assert.ok(cost.bytes < VIEW_BUDGET.bytes / 20 && cost.nodes < VIEW_BUDGET.nodes / 10, `${cost.bytes} bytes, ${cost.nodes} nodes`)
  assert.deepEqual(panel.errors, [])
})

test('review fault 3: a write carries the token of the project shown; refused for another, the view reads the setup again and drops what was typed', async () => {
  let current: CoreStatus = { ...ALL_READY, workspace: { name: 'main', reason: 'focused' }, settings: SETTINGS }
  let statusReads = 0
  const host = orcaHost({
    capabilities: CAPABILITIES,
    requests: {
      'core.status': () => {
        statusReads++
        return current
      },
      'core.setSetting': () => refusedAnswer('settings_scope_changed') as never
    }
  })
  panel = await mount(CORE, { host, locale: 'en' })
  const field = { type: 'Input', label: 'Metadata location' }
  await panel.type(field, 'origin/shop', { replace: true })
  // Another project is worked on now, its worktree also called `main`.
  current = { ...current, settings: { ...SETTINGS, token: 'token-outlet', values: { ...DEFAULT_VALUES, metadataRef: 'origin/outlet' } } }
  const before = statusReads
  await panel.submit(field)
  const sent = host.calls.filter((call) => call.method === 'plugin.request' && (call.params as { name?: string }).name === 'core.setSetting')
  assert.deepEqual((sent[0].params as { input: unknown }).input, { key: 'metadataRef', value: 'origin/shop', token: 'token-shop' })
  assert.equal(statusReads, before + 1, 'the setup is read again')
  assert.equal(panel.find(field)?.props.value, 'origin/outlet', 'the outlet’s own value, nothing typed for the shop')
  assert.equal(refusalUnder(panel, 'Metadata location'), undefined)
  assert.deepEqual(panel.errors, [])
})

test('review fault 3: what was typed belongs to the scope shown: a setup of another scope drops it, whatever the workspace is called', async () => {
  let current: CoreStatus = { ...ALL_READY, workspace: { name: 'main', reason: 'focused' }, settings: SETTINGS }
  const host = orcaHost({ capabilities: CAPABILITIES, requests: { 'core.status': () => current } })
  panel = await mount(CORE, { host, locale: 'en' })
  const field = { type: 'Input', label: 'Metadata location' }
  await panel.type(field, 'origin/typed', { replace: true })
  current = { ...current, settings: { ...SETTINGS, token: 'token-outlet' } }
  await panel.press({ role: 'button', label: 'Refresh' })
  assert.equal(panel.find(field)?.props.value, 'origin/data/metadata')
})

test('review fault 5: every label of the settings fits a label, 24 characters, in both languages', async () => {
  const status: CoreStatus = { ...ALL_READY, b2c: { found: false, version: null, reason: 'b2c_not_found' }, settings: SETTINGS }
  for (const locale of ['en', 'es']) {
    panel = await mount(CORE, { host: hostSetting(status).host, locale, persisted: { plugin: { setupSuffixesOpen: true } } })
    const labels: string[] = []
    for (const type of ['Input', 'Select', 'Switch', 'Checkbox', 'Collapsible']) {
      for (const element of panel.findAll({ type })) {
        if (element.label) labels.push(element.label)
        for (const option of (element.props.options as { label: string }[] | undefined) ?? []) labels.push(option.label)
      }
    }
    for (const button of panel.findAll({ type: 'Button' })) if (button.text) labels.push(button.text)
    // The one label no control repeats as its own: the log files' list's.
    const files = panel.find({ type: 'Text', text: locale === 'es' ? 'Ficheros de log' : 'Log files' })
    assert.ok(files?.text, `${locale}: the log files' label`)
    labels.push(files.text)
    assert.ok(labels.length >= 20, `${locale}: ${labels.length} labels`)
    for (const label of labels) assert.ok(label.length <= LABEL_MAX_CHARS, `${locale} "${label}": ${label.length} characters`)
    panel.unmount()
  }
  panel = undefined
})

test('review round 2: settings that cannot be changed now say why in one line, with a way to ask again, in both languages', async () => {
  for (const [locale, line, recheck] of [
    ['en', 'Orca did not list this project just now: nothing can be set.', 'Check again'],
    ['es', 'Orca no ha listado este proyecto ahora: no se puede cambiar nada.', 'Comprobar']
  ] as const) {
    let reads = 0
    const status: CoreStatus = { ...ALL_READY, settings: { ...SETTINGS, token: null, stale: true } }
    const host = orcaHost({
      capabilities: CAPABILITIES,
      requests: {
        'core.status': () => {
          reads++
          return status
        }
      }
    })
    panel = await mount(CORE, { host, locale })
    assert.ok(panel.find({ text: line }), locale)
    assert.ok(line.length <= NOTICE_MAX_CHARS)
    assert.equal(panel.find({ type: 'Input', label: locale === 'es' ? 'Ubicación de metadatos' : 'Metadata location' })?.disabled, true)
    const before = reads
    await panel.press({ type: 'Button', text: recheck })
    assert.equal(reads, before + 1, 'asked again')
    panel.unmount()
  }
  panel = undefined
})

test('a view whose header has a refresh of its own: the status line leaves its refresh out, and the view’s one reads the setup again too', async () => {
  let pieceReads = 0
  const own: PanelSection = {
    ...viewOf('sandbox', 'Sandbox and upload', 'Sandbox y subida'),
    refreshes: true,
    render: () => (
      <ViewHeader
        title="Sandbox"
        actions={[
          {
            icon: 'refresh',
            label: 'Read again',
            onPress: () => {
              refreshSetup()
              pieceReads++
            }
          }
        ]}
      />
    )
  }
  const shown = await mount(panelOver([own, viewOf('errors', 'Errors', 'Errores')]), { host: hostAnswering(ALL_READY), locale: 'en', persisted: { plugin: { view: 'sandbox' } } })
  panel = shown
  assert.deepEqual(shown.errors, [])
  assert.equal(shown.find({ role: 'button', label: 'Refresh' }), null, 'one refresh: the view’s')
  const reads = () => shown.host.calls.filter((call) => call.method === 'plugin.request' && (call.params as { name?: string }).name === 'core.status').map((call) => (call.params as { input?: { recheck?: boolean } }).input?.recheck === true)
  const before = reads().length
  await shown.press({ role: 'button', label: 'Read again' })
  assert.equal(pieceReads, 1)
  assert.deepEqual(reads().slice(before), [true], 'the setup read again, b2c’s version with it, as the status line’s refresh does')
  // A view with none keeps the status line's.
  const errors = barButtons(shown).find((button) => button.text === 'Errors')
  assert.ok(errors)
  await shown.press(errors)
  assert.ok(shown.find({ role: 'button', label: 'Refresh' }))
})
