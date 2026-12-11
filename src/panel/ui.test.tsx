// The building blocks of the panel: what each one draws, with Orca's own components only, and
// that Orca would drop none of their props.
import { atom, Button, derived, read, RelativeTime, Select, set, Stack, Text, type Gap, type OrcaNode } from 'orca'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { afterEach, assert, mount, test, type TestPanel } from 'orca/testing'
import { LABEL_MAX_CHARS, treeCost, VIEW_BUDGET } from './panel'
import {
  Actions,
  Control,
  CONTROL_GAP,
  Empty,
  ErrorState,
  FIELD_MIN_WIDTH,
  LABEL_CHAR_PX,
  LABEL_GAP_PX,
  LABEL_COLUMN_MAX_PX,
  LABEL_SLACK_PX,
  labelColumnWidth,
  labelTextWidth,
  longestWord,
  MaskedText,
  memo,
  MARK_WIDTH,
  MAX_ROWS,
  Notice,
  NOTICE_ICONS,
  NOTICE_MAX_CHARS,
  NoticeLine,
  PAGE_SIZE,
  placeholderParts,
  PLAIN_ROW_NODES,
  PlainList,
  PlainRow,
  RICH_ROW_MAX_NODES,
  RICH_ROW_NODES,
  RichRow,
  Section,
  SECTION_GAP,
  SECTION_PADDING,
  sectionTitle,
  ShowMore,
  StateBadge,
  StateMark,
  TextField,
  TITLE_MIN_PX,
  TONES,
  VIEW_GAP,
  ViewHeader,
  type StateTone
} from './ui'
import * as ui from './ui'
import { row as rowOf } from './testing'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

/** Mounts a component and checks that Orca would draw it as written. */
async function draw(component: () => OrcaNode): Promise<TestPanel> {
  panel = await mount(component)
  assert.deepEqual(panel.errors, [])
  assert.deepEqual(panel.warnings, [])
  return panel
}

test('every tone of the plugin is drawn with one of Orca’s, and no two share one', () => {
  const tones: StateTone[] = ['ok', 'busy', 'attention', 'failed', 'off']
  assert.deepEqual(Object.keys(TONES).sort(), [...tones].sort())
  assert.deepEqual(tones.map((tone) => TONES[tone]), ['success', 'accent', 'warning', 'danger', 'neutral'])
})

test('StateBadge draws its words in the tone’s colour', async () => {
  const shown = await draw(() => <StateBadge tone="attention">Incomplete</StateBadge>)
  const badge = shown.find({ type: 'Badge' })
  assert.equal(badge?.text, 'Incomplete')
  assert.equal(badge?.props.tone, 'warning')
})

test('StateMark is a dot, a hollow ring when off, a spinner while busy, Orca’s success badge when ok, all the same width', async () => {
  /** The mark itself, inside the box that gives every mark one width. */
  const markOf = (shown: TestPanel) => {
    const frame = shown.tree()
    assert.ok(frame && typeof frame === 'object', 'drawn')
    assert.equal(frame.type, 'Box')
    assert.equal(frame.props?.width, MARK_WIDTH)
    assert.equal(frame.props?.shrink, false)
    return shown.findAll({ type: 'Box' }).find((box) => box.props.width === 10)
  }
  // Live run: ok was a Box tinted success, which Orca draws in faint tints, grey beside "Ready".
  // It is Orca's success badge with no words: a solid green dot in a small outline.
  let shown = await draw(() => <StateMark tone="ok" />)
  assert.equal(markOf(shown), undefined)
  const badge = shown.find({ type: 'Badge' })
  assert.equal(badge?.props.tone, 'success')
  assert.equal(shown.findAll({ type: 'Text' }).length, 0, 'no words: the text beside it says the state')
  shown.unmount()
  shown = await draw(() => <StateMark tone="attention" />)
  assert.deepEqual({ ...markOf(shown)?.props }, { width: 10, height: 10, radius: 'full', border: 'warning', background: 'warning' })
  shown.unmount()
  shown = await draw(() => <StateMark tone="failed" />)
  assert.equal(markOf(shown)?.props.background, 'danger')
  shown.unmount()
  shown = await draw(() => <StateMark tone="off" />)
  assert.equal(markOf(shown)?.props.border, true)
  assert.equal(markOf(shown)?.props.background, undefined)
  shown.unmount()
  shown = await draw(() => <StateMark tone="busy" label="Uploading" />)
  assert.equal(markOf(shown), undefined)
  const spinner = shown.find({ type: 'Spinner' })
  assert.equal(spinner?.props.label, 'Uploading')
  assert.equal(spinner?.props.labelHidden, true)
})

test('Actions lays its buttons side by side and wraps them when narrow', async () => {
  const shown = await draw(() => (
    <Actions>
      <Button>Deploy all</Button>
      <Button variant="outline">Reload</Button>
    </Actions>
  ))
  assert.equal(shown.find({ type: 'Row' })?.props.wrap, true)
  assert.equal(shown.findAll({ role: 'button' }).length, 2)
})

test('Empty is Orca’s empty state with one line of guidance', async () => {
  const shown = await draw(() => <Empty title="No errors" guidance="New errors of the log appear here." icon="warning" />)
  const empty = shown.find({ type: 'EmptyState' })
  assert.equal(empty?.label, 'No errors')
  assert.equal(empty?.props.description, 'New errors of the log appear here.')
  assert.equal(empty?.props.icon, 'warning')
  assert.match(shown.summary().join('\n'), /No errors/)
})

test('ErrorState says what failed and why, and retries only when given a way to', async () => {
  let retried = 0
  let shown = await draw(() => <ErrorState title="The sandbox could not be read" message="b2c ended with an error." retryLabel="Try again" onRetry={() => retried++} />)
  assert.match(shown.summary().join('\n'), /The sandbox could not be read/)
  assert.equal(shown.find({ type: 'Callout' })?.props.tone, 'danger')
  assert.ok(shown.find({ text: 'b2c ended with an error.' }))
  await shown.press({ role: 'button', text: 'Try again' })
  assert.equal(retried, 1)
  shown.unmount()
  // While busy the retry waits.
  shown = await draw(() => <ErrorState title="Failed" message="Why" retryLabel="Try again" busy onRetry={() => retried++} />)
  assert.equal(shown.find({ role: 'button', text: 'Try again' })?.disabled, true)
  shown.unmount()
  // Without a retry, no button.
  shown = await draw(() => <ErrorState title="Failed" message="Why" />)
  assert.equal(shown.find({ role: 'button' }), null)
})

test('Notice is compact: an icon by its tone, a short title, one line, and one button', async () => {
  let fixed = 0
  let shown = await draw(() => <Notice tone="attention" title="No dw.json" detail="Add one at the workspace root." action={{ label: 'Check again', icon: 'refresh', onPress: () => fixed++ }} />)
  const callout = shown.find({ type: 'Callout' })
  assert.equal(callout?.props.tone, 'warning')
  assert.equal(callout?.props.icon, 'warning')
  assert.equal(callout?.props.title, 'No dw.json')
  const line = shown.find({ text: 'Add one at the workspace root.' })
  // The line wraps, never cut: at 300 px it may take two lines, and the fix is in it.
  assert.equal(line?.props.truncate, undefined)
  // Its row wraps, so when the line takes the width the button goes under it, still seen.
  assert.equal(shown.findAll({ type: 'Row' }).find((row) => row.props.justify === 'between')?.props.wrap, true)
  assert.equal(shown.findAll({ role: 'button' }).length, 1)
  await shown.press({ type: 'Button', text: 'Check again' })
  assert.equal(fixed, 1)
  shown.unmount()
  // Each tone has an icon of its own, so the tone is never told by colour alone.
  const tones: StateTone[] = ['ok', 'busy', 'attention', 'failed', 'off']
  assert.deepEqual(tones.map((tone) => NOTICE_ICONS[tone]), ['check', 'info', 'warning', 'error', 'info'])
  // A title alone draws no empty row.
  shown = await draw(() => <Notice tone="failed" title="Upload stopped" />)
  assert.equal(shown.find({ type: 'Row' }), null)
})

test('NoticeLine is one line with a mark and at most a small button, never a callout', async () => {
  let opened = 0
  const shown = await draw(() => <NoticeLine tone="attention" text="Sandbox not set up" action={{ label: 'Open setup', icon: 'settings', onPress: () => opened++ }} />)
  assert.equal(shown.find({ type: 'Callout' }), null)
  assert.equal(shown.find({ text: 'Sandbox not set up' })?.props.truncate, undefined, 'it wraps, never cut')
  // Its outer row wraps, so the button goes under the text when narrow.
  const root = shown.tree() as { type?: string; props?: Record<string, unknown> } | null
  assert.equal(root?.type, 'Row')
  assert.equal(root?.props?.wrap, true)
  assert.equal(shown.find({ type: 'Button' })?.props.variant, 'ghost')
  await shown.press({ type: 'Button', text: 'Open setup' })
  assert.equal(opened, 1)
})

test('MaskedText draws what masking put in place of a value as code, the words around it as text', async () => {
  assert.deepEqual(placeholderParts('order #, amount #.# EUR at <host> for ***'), [
    { text: 'order ', placeholder: false },
    { text: '#', placeholder: true },
    { text: ', amount ', placeholder: false },
    { text: '#.#', placeholder: true },
    { text: ' EUR at ', placeholder: false },
    { text: '<host>', placeholder: true },
    { text: ' for ', placeholder: false },
    { text: '***', placeholder: true }
  ])
  assert.deepEqual(placeholderParts('nothing masked'), [{ text: 'nothing masked', placeholder: false }])
  const shown = await draw(() => <MaskedText text="Failed for <code> on <host>" />)
  assert.deepEqual(shown.findAll({ type: 'Code' }).map((code) => code.text), ['<code>', '<host>'])
  assert.equal(shown.find({ type: 'Text' })?.props.truncate, undefined, 'it wraps')
})

test('ShowMore draws a page more at a time, and stops at MAX_ROWS with a line on what is not drawn', async () => {
  let more = 0
  const label = (left: number) => `Show ${left} more`
  const capped = (left: number) => `${left} more not shown`
  let shown = await draw(() => <ShowMore shown={PAGE_SIZE} total={300} label={label} capped={capped} onPress={() => more++} />)
  await shown.press({ type: 'Button', text: `Show ${300 - PAGE_SIZE} more` })
  assert.equal(more, 1)
  shown.unmount()
  shown = await draw(() => <ShowMore shown={MAX_ROWS} total={300} label={label} capped={capped} onPress={() => more++} />)
  assert.equal(shown.find({ type: 'Button' }), null)
  assert.ok(shown.find({ text: `${300 - MAX_ROWS} more not shown` }))
  shown.unmount()
  shown = await draw(() => <ShowMore shown={30} total={30} label={label} capped={capped} onPress={() => more++} />)
  assert.equal(shown.tree(), null)
})

test('memo builds a value once per change of its inputs, where Orca’s derived builds it on every draw', async () => {
  const list = atom<readonly number[]>(Array.from({ length: 1000 }, (_, i) => i))
  const query = atom('')
  const other = atom(0)
  let memoBuilds = 0
  let derivedBuilds = 0
  const filtered = memo(
    () => [read(list), read(query)],
    () => {
      memoBuilds++
      return read(list).filter((n) => String(n).includes(read(query)))
    }
  )
  const viaDerived = derived(() => {
    derivedBuilds++
    return read(list).length
  })
  derivedBuilds = 0
  panel = await mount(() => (
    <Text>
      {`${filtered().length} of ${read(viaDerived)}, ${read(other)}`}
    </Text>
  ))
  assert.ok(panel.find({ text: '1000 of 1000, 0' }))
  // Something it does not read changes: the draw runs again, the value is not built again.
  for (let i = 1; i <= 5; i++) set(other, i)
  await panel.settled()
  assert.ok(panel.find({ text: '1000 of 1000, 5' }))
  assert.equal(memoBuilds, 1)
  // Orca's derived is built on each draw: why the views use memo for what grows with their data.
  assert.ok(derivedBuilds >= 2, `${derivedBuilds} builds`)
  // An input changes: built once more, and the draw follows it.
  set(query, '99')
  await panel.settled()
  assert.ok(panel.find({ text: '19 of 1000, 5' }))
  assert.equal(memoBuilds, 2)
})

// ---------------------------------------------------------------------------------------------
// The blocks in Orca's style (phase 12)

test('ViewHeader holds a title, a muted subtitle under it, both cut, and its actions as named icons', async () => {
  const pressed: string[] = []
  let shown = await draw(() => (
    <ViewHeader
      title="Setup"
      subtitle="garden-shop-checkout-fix"
      actions={[
        { icon: 'refresh', label: 'Refresh', onPress: () => pressed.push('refresh') },
        { icon: 'settings', label: 'Open setup', disabled: true, onPress: () => pressed.push('setup') }
      ]}
    />
  ))
  const texts = shown.findAll({ type: 'Text' })
  assert.deepEqual(texts.map((item) => item.text), ['Setup', 'garden-shop-checkout-fix'])
  assert.equal(texts[0].props.weight, 'semibold')
  assert.equal(texts[1].props.muted, true)
  assert.ok(texts.every((item) => item.props.truncate === true))
  // Icons only, each named: Orca shows the name as its tooltip.
  assert.deepEqual(shown.findAll({ type: 'IconButton' }).map((item) => [item.label, item.props.icon, item.disabled]), [
    ['Refresh', 'refresh', false],
    ['Open setup', 'settings', true]
  ])
  assert.equal(shown.find({ type: 'Button' }), null)
  assert.equal(shown.find({ type: 'Heading' }), null)
  await shown.press({ role: 'button', label: 'Refresh' })
  assert.deepEqual(pressed, ['refresh'])
  shown.unmount()
  // No subtitle and no actions: the title alone.
  shown = await draw(() => <ViewHeader title="Setup" />)
  assert.deepEqual(shown.findAll({ type: 'Text' }).map((item) => item.text), ['Setup'])
  assert.equal(shown.find({ type: 'IconButton' }), null)
})

/** The types of a node's children, in order. */
function childTypes(node: unknown): unknown[] | undefined {
  return node && typeof node === 'object' && 'children' in node ? (node as { children?: unknown[] }).children?.map((child) => (typeof child === 'object' && child ? (child as { type: string }).type : child)) : undefined
}

/** The child of a node at `index`, or undefined. */
function childOf(node: unknown, index: number): { type: string; props?: Record<string, unknown>; children?: unknown[] } | undefined {
  const child = node && typeof node === 'object' && 'children' in node ? (node as { children?: unknown[] }).children?.[index] : undefined
  return child && typeof child === 'object' ? (child as { type: string; props?: Record<string, unknown>; children?: unknown[] }) : undefined
}

test('RichRow: a mark, a list item that opens it with its title and pills on one line, a muted subtitle, and its actions as named icons', async () => {
  const pressed: string[] = []
  let shown = await draw(() => (
    <RichRow
      lead={{ tone: 'failed' }}
      title="CartHelpers.js"
      subtitle="app_custom/cartridge/scripts/helpers"
      pills={[
        { label: '3×', tone: 'failed' },
        { label: 'new', tone: 'attention' }
      ]}
      actions={[
        { icon: 'play', label: 'Deploy', onPress: () => pressed.push('deploy') },
        { icon: 'delete', label: 'Forget', onPress: () => pressed.push('forget') }
      ]}
      onPress={() => pressed.push('open')}
    />
  ))
  const row = shown.tree()
  assert.ok(row && typeof row === 'object' && row.type === 'Row', 'one row')
  const mark = row.children?.[0]
  assert.ok(mark && typeof mark === 'object' && mark.type === 'Box' && mark.props?.width === MARK_WIDTH, 'it leads with a state mark')
  // No link: Orca draws one as a button, whose wrapped lines the browser centres. The row's list
  // item is what opens it, left-aligned as every list item is.
  assert.equal(shown.find({ type: 'Link' }), null, 'the title is no link')
  assert.ok(shown.find(rowOf('CartHelpers.js'))?.props.onPress, 'its list item opens it')
  // The title and its pills share a line, the pills at its right, held together; the title keeps
  // TITLE_MIN_PX beside them and grows to the rest, so a long title wraps beside them, and only a
  // line narrower than that puts them under it, as one. The title is never cut.
  const body = childOf(row, 1)
  assert.ok(body?.type === 'Box', 'then its body')
  assert.deepEqual(childTypes(body), ['List'])
  const item = childOf(childOf(body, 0), 0)
  assert.equal(item?.type, 'ListItem')
  assert.deepEqual(childTypes(item), ['Row', 'Text'], 'the title’s line, then the subtitle under it')
  const line = childOf(item, 0)
  assert.ok(line?.props?.wrap === true && line.props.align === 'start', 'a line for the title and its pills, at the top of the title')
  assert.deepEqual(childTypes(line), ['Box', 'Row'])
  assert.deepEqual([childOf(line, 0)?.props?.width, childOf(line, 0)?.props?.grow], [TITLE_MIN_PX, true])
  assert.equal(shown.find({ type: 'Text', text: 'CartHelpers.js' })?.props.truncate, undefined, 'the title wraps, never cut')
  const subtitle = shown.find({ type: 'Text', text: 'app_custom/cartridge/scripts/helpers' })
  assert.equal(subtitle?.props.muted, true)
  assert.equal(subtitle?.props.truncate, true, 'a path is cut, never the name')
  assert.deepEqual(shown.findAll({ type: 'Badge' }).filter((badge) => badge.text).map((badge) => [badge.text, badge.props.tone]), [
    ['3×', 'danger'],
    ['new', 'warning']
  ])
  assert.deepEqual(shown.findAll({ type: 'IconButton' }).map((item) => item.label), ['Deploy', 'Forget'])
  await shown.press(rowOf('CartHelpers.js'))
  await shown.press({ role: 'button', label: 'Forget' })
  assert.deepEqual(pressed, ['open', 'forget'])
  shown.unmount()
  // Without a press, the list item opens nothing; current, it is tinted and its title bold; a
  // subtitle may be any node, drawn as given.
  shown = await draw(() => (
    <RichRow
      lead={{ tone: 'ok' }}
      title="main"
      current
      subtitle={
        <Text size="sm" muted>
          <RelativeTime at={0} />
        </Text>
      }
    />
  ))
  assert.deepEqual([shown.find(rowOf('main'))?.props.onPress, shown.find(rowOf('main'))?.props.current], [undefined, true])
  assert.equal(shown.find({ type: 'Text', text: 'main' })?.props.weight, 'semibold')
  assert.ok(shown.find({ type: 'RelativeTime' }))
  shown.unmount()
  // One pill stands on the title's line as it is, at its right; with no lead, the row starts with
  // its body, the state said once, by the pill.
  shown = await draw(() => <RichRow title="Sandbox" pills={[{ label: 'Ready', tone: 'ok' }]} />)
  const one = shown.tree()
  assert.ok(one && typeof one === 'object')
  assert.deepEqual(one.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Box'])
  assert.equal(shown.find({ type: 'Spinner' }), null)
  const oneLine = childOf(childOf(childOf(childOf(one, 0), 0), 0), 0)
  assert.ok(oneLine, 'a line for the title and its pill')
  assert.deepEqual(childTypes(oneLine), ['Box', 'Badge'])
})

test('RichRow led by an icon of its own: a named icon button that opens the item, disabled with nothing to open', async () => {
  let opened = 0
  let shown = await draw(() => <RichRow lead={{ icon: 'search', label: 'Open Errors', onPress: () => opened++ }} title="Errors" pills={[{ label: 'Available', tone: 'ok' }]} />)
  const row = shown.tree()
  assert.ok(row && typeof row === 'object')
  assert.deepEqual(row.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['IconButton', 'Box'])
  const icon = shown.find({ type: 'IconButton' })
  assert.deepEqual([icon?.label, icon?.props.icon, icon?.disabled], ['Open Errors', 'search', false])
  await shown.press({ role: 'button', label: 'Open Errors' })
  assert.equal(opened, 1)
  shown.unmount()
  // Nothing to open: the icon is still drawn, disabled, never a button that does nothing.
  shown = await draw(() => <RichRow lead={{ icon: 'code', label: 'ISML' }} title="ISML" pills={[{ label: 'Available', tone: 'ok' }]} />)
  assert.deepEqual([shown.find({ type: 'IconButton' })?.label, shown.find({ type: 'IconButton' })?.disabled], ['ISML', true])
})

test('a row’s time sits on its title’s line, before its pills and held with them, in place of the line under the title', async () => {
  const shown = await draw(() => (
    <Stack gap="sm">
      <RichRow title="TypeError: alpha is undefined" at={0} pills={[{ label: '4×', tone: 'attention' }]} actions={[{ icon: 'check', label: 'Mark seen', onPress: noop }]} onPress={noop} />
      <PlainList label="Seen">
        <PlainRow title="TypeError: gamma is undefined" at={0} pills={[{ label: '2×', tone: 'off' }]} onPress={noop} />
      </PlainList>
    </Stack>
  ))
  for (const title of ['TypeError: alpha is undefined', 'TypeError: gamma is undefined']) {
    const item = shown.find(rowOf(title))
    assert.ok(item, title)
    // The title's line is the item's first child: the title's box, then the time and the pill held
    // together (the kit lists the rows that hold no wrapping line).
    const titleText = shown.find({ type: 'Text', text: title })
    assert.ok(titleText)
    const line = parentOf(parentOf(titleText.path))
    assert.equal(parentOf(line), item.path, `${title}: the title's line is in the list item`)
    const held = shown.findAll({ type: 'Row' }).find((row) => parentOf(row.path) === line)
    assert.ok(held, `${title}: the time and the pill held together on the title's line`)
    const time = shown.findAll({ type: 'RelativeTime' }).find((each) => each.path.startsWith(`${item.path}/`))
    assert.ok(time && parentOf(time.path) === held.path, `${title}: the time on the title's line`)
    assert.deepEqual([time.props.muted, time.props.format], [true, 'short'])
    const badge = shown.findAll({ type: 'Badge' }).find((each) => each.path.startsWith(`${item.path}/`))
    assert.ok(badge && parentOf(badge.path) === held.path, `${title}: the pill beside it`)
    // Nothing under the title's line: the time is in its place.
    assert.equal(shown.findAll({ type: 'Text' }).filter((each) => parentOf(each.path) === item.path).length, 0, `${title}: no line under the title`)
  }
  shown.unmount()
})

/** The path of the element that holds `path`'s element. */
function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

test('PlainRow is Orca’s own list item, in its list: an icon, its title with its pills on one line, its description under them', async () => {
  let opened = 0
  const shown = await draw(() => (
    <PlainList label="Environments">
      <PlainRow icon="warning" title="Staging" description="No usable credentials" pills={[{ label: 'Incomplete', tone: 'attention' }]} />
      <PlainRow icon="check" title="Sandbox" pills={[{ label: 'Ready', tone: 'ok' }]} current onPress={() => opened++} />
    </PlainList>
  ))
  assert.equal(shown.find({ type: 'List' })?.label, 'Environments')
  const rows = shown.findAll({ type: 'ListItem' })
  // The title is drawn in the item, not as its title, which Orca cuts and puts the pills under.
  assert.deepEqual(rows.map((row) => [row.label, row.text, row.props.icon]), [
    [undefined, 'Staging Incomplete No usable credentials', 'warning'],
    [undefined, 'Sandbox Ready', 'check']
  ])
  const list = shown.tree()
  const staging = childOf(list, 0)
  assert.deepEqual(childTypes(staging), ['Row', 'Text'], 'the title’s line, then the description under it')
  assert.deepEqual(childTypes(childOf(staging, 0)), ['Box', 'Badge'], 'the pill on the title’s line, at its right')
  const description = shown.find({ type: 'Text', text: 'No usable credentials' })
  assert.deepEqual([description?.props.muted, description?.props.truncate], [true, true])
  assert.equal(shown.find({ type: 'Text', text: 'Staging' })?.props.truncate, undefined, 'the title wraps, never cut')
  assert.deepEqual(shown.findAll({ type: 'Badge' }).map((badge) => [badge.text, badge.props.tone]), [
    ['Incomplete', 'warning'],
    ['Ready', 'success']
  ])
  // The row chosen still reads as chosen: Orca tints the item, and its title is bold.
  assert.equal(shown.find(rowOf('Sandbox'))?.props.current, true)
  assert.equal(shown.find({ type: 'Text', text: 'Sandbox' })?.props.weight, 'semibold')
  await shown.press(rowOf('Sandbox'))
  assert.equal(opened, 1)
  // Orca refuses a list item outside a list: the block is always drawn in its PlainList.
  assert.deepEqual(shown.refusals, [])
})

test('Section folds what it holds under its title, with its count written in it', async () => {
  const open = atom(true)
  const shown = await draw(() => (
    <Section title="Environments" count={4} open={read(open)} onOpenChange={(next) => set(open, next)}>
      <Text>Sandbox</Text>
    </Section>
  ))
  assert.equal(sectionTitle('Workspaces', 3), 'Workspaces (3)')
  assert.equal(sectionTitle('Workspace'), 'Workspace')
  assert.equal(shown.find({ type: 'Collapsible' })?.label, 'Environments (4)')
  assert.ok(shown.find({ text: 'Sandbox' }))
  // What it holds stands apart from its title, its rows further apart than a label from its control
  // and closer than two sections.
  const tree = shown.tree()
  const body = tree && typeof tree === 'object' ? tree.children?.[0] : undefined
  assert.ok(body && typeof body === 'object' && body.type === 'Box', 'a box under the title')
  assert.deepEqual([body.props?.paddingY, body.props?.gap], [SECTION_PADDING, SECTION_GAP])
  const order = ['none', 'xs', 'sm', 'md', 'lg']
  assert.ok(order.indexOf(CONTROL_GAP) < order.indexOf(SECTION_GAP) && order.indexOf(SECTION_GAP) < order.indexOf(VIEW_GAP), 'label, then rows, then sections')
  assert.ok(order.indexOf(SECTION_PADDING) > order.indexOf('none'), 'a visible gap under the title')
  await shown.toggle({ type: 'Collapsible', label: 'Environments (4)' })
  assert.equal(read(open), false)
  assert.equal(shown.find({ text: 'Sandbox' }), null, 'folded away')
  // Its actions are not drawn in it: they go in the view's header.
  assert.equal(shown.find({ role: 'button' }), null)
})

test('Section: a nested section stands as far from the rows before it as the view puts two sections', async () => {
  const shown = await draw(() => (
    <Stack gap={VIEW_GAP}>
      <Section
        title="Environments"
        open
        onOpenChange={noop}
        sections={
          <Section title="Key suffixes" open onOpenChange={noop}>
            <Text>Development</Text>
          </Section>
        }
      >
        <Text>Sandbox</Text>
      </Section>
      <Section title="Sandbox" open onOpenChange={noop}>
        <Text>dw.json keys</Text>
      </Section>
    </Stack>
  ))
  const view = shown.tree()
  assert.ok(view && typeof view === 'object')
  const outer = view.children?.[0]
  assert.ok(outer && typeof outer === 'object' && outer.type === 'Collapsible')
  // Under the outer title: its rows (apart from the title as any section's), then the nested
  // section VIEW_GAP from them, as the view's next section is VIEW_GAP from the outer one's rows.
  const holder = outer.children?.[0]
  assert.ok(holder && typeof holder === 'object' && holder.type === 'Box')
  assert.deepEqual([holder.props?.direction, holder.props?.gap, holder.props?.paddingY], ['column', VIEW_GAP, undefined])
  assert.deepEqual(holder.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Box', 'Collapsible'])
  const rows = holder.children?.[0]
  const nested = holder.children?.[1]
  assert.ok(rows && typeof rows === 'object' && nested && typeof nested === 'object')
  assert.deepEqual([rows.props?.paddingY, rows.props?.gap], [SECTION_PADDING, SECTION_GAP])
  // Each section's rows end with the same padding, nested or not, and nothing is added after a
  // nested one: what follows it is no farther than what follows any other.
  const nestedRows = nested.children?.[0]
  const next = view.children?.[1]
  const nextRows = next && typeof next === 'object' ? next.children?.[0] : undefined
  assert.ok(nestedRows && typeof nestedRows === 'object' && nextRows && typeof nextRows === 'object')
  assert.deepEqual([nestedRows.props?.paddingY, nextRows.props?.paddingY], [SECTION_PADDING, SECTION_PADDING])
  assert.equal(view.props?.gap, VIEW_GAP)
})

test('Control: a state or a value beside its label; any other control under its label; a refusal under it', async () => {
  let shown = await draw(() => (
    <Control label="Why" beside>
      It is focused
    </Control>
  ))
  assert.equal(shown.find({ type: 'Row' })?.props.justify, 'between')
  const texts = shown.findAll({ type: 'Text' })
  assert.deepEqual(texts.map((item) => item.text), ['Why', 'It is focused'])
  assert.deepEqual([texts[0].props.muted, texts[0].props.size], [true, 'sm'])
  assert.ok(texts.every((item) => item.props.truncate === true))
  shown.unmount()
  shown = await draw(() => (
    <Control label="dw.json file" beside error="The dw.json file could not be read.">
      <StateBadge tone="failed">Not valid JSON</StateBadge>
    </Control>
  ))
  assert.equal(shown.find({ type: 'Badge' })?.text, 'Not valid JSON')
  assert.equal(shown.find({ type: 'Text', text: 'The dw.json file could not be read.' })?.props.tone, 'danger')
  shown.unmount()
  // Above: the one label shown, small and muted (a section's title is the heavier), close to the
  // control, which hides its own; the refusal under it.
  shown = await draw(() => (
    <Control label="Check every" error="That interval is not offered.">
      <Select label="Check every" labelHidden value="0" options={[{ value: '0', label: 'Only when asked' }]} />
    </Control>
  ))
  assert.equal(shown.find({ type: 'Field' }), null)
  const stack = shown.tree()
  assert.ok(stack && typeof stack === 'object' && stack.type === 'Stack' && stack.props?.gap === CONTROL_GAP)
  assert.deepEqual(stack.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Text', 'Select', 'Text'])
  const label = shown.find({ type: 'Text', text: 'Check every' })
  assert.deepEqual([label?.props.size, label?.props.muted, label?.props.weight], ['sm', true, undefined])
  assert.equal(shown.find({ type: 'Text', text: 'That interval is not offered.' })?.props.tone, 'danger')
  assert.equal(shown.find({ type: 'Select' })?.props.labelHidden, true)
  shown.unmount()
  // In a column: one line as a text field's, the label in the column and the control filling the
  // rest of the line; it goes under the label when the line cannot hold both.
  shown = await draw(() => (
    <Control label="Read errors" column={labelColumnWidth(['Read errors'])} error="That interval is not offered.">
      <Select label="Read errors" labelHidden value="0" options={[{ value: '0', label: 'Only when asked' }]} />
    </Control>
  ))
  const outer = shown.tree()
  assert.ok(outer && typeof outer === 'object' && outer.type === 'Stack')
  assert.deepEqual(outer.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Row', 'Text'])
  const line = outer.children?.[0]
  assert.ok(line && typeof line === 'object')
  assert.deepEqual([line.props?.gap, line.props?.wrap], [CONTROL_GAP, true])
  const [labelBox, controlBox] = line.children ?? []
  assert.ok(labelBox && typeof labelBox === 'object' && controlBox && typeof controlBox === 'object')
  assert.equal(labelBox.props?.minWidth, labelColumnWidth(['Read errors']))
  assert.deepEqual([controlBox.props?.grow, controlBox.props?.minWidth], [true, FIELD_MIN_WIDTH])
  const fill = controlBox.children?.[0]
  assert.ok(fill && typeof fill === 'object' && fill.props?.grow === true)
  assert.deepEqual(fill.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Select'])
  assert.equal(shown.find({ type: 'Text', text: 'That interval is not offered.' })?.props.tone, 'danger')
})

test('TextField: its label, the field and Save on one line; the field and Save go under it together', async () => {
  let saved: string[] = []
  let shown = await draw(() => <TextField label="Metadata location" value="origin/data/metadata" dirty saveLabel="Save" onChange={noop} onSave={(value) => saved.push(value)} />)
  const line = shown.tree()
  assert.ok(line && typeof line === 'object' && line.type === 'Row' && line.props?.wrap === true, 'one line that wraps')
  // As close to its label as any control is, also once the field and Save wrap under it.
  assert.equal(line.props?.gap, CONTROL_GAP)
  assert.deepEqual(line.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Box', 'Box'])
  // The label stands in its own column, at least as wide as its label is estimated to need with
  // room after it, never a limit on its text: a label wider than its estimate pushes its input
  // rather than break a word.
  const column = line.children?.[0]
  assert.ok(column && typeof column === 'object')
  assert.deepEqual([column.props?.minWidth, column.props?.width, column.props?.maxWidth], [labelColumnWidth(['Metadata location']), undefined, LABEL_COLUMN_MAX_PX])
  assert.deepEqual(column.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Text'])
  // The field and its button are one box, which keeps a width of its own: when the line cannot
  // hold it beside the label, it goes under the label whole.
  const group = line.children?.[1]
  assert.ok(group && typeof group === 'object' && group.props?.direction === 'row' && group.props?.minWidth === FIELD_MIN_WIDTH && group.props?.grow === true)
  assert.deepEqual(group.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Box', 'Button'])
  const label = shown.find({ type: 'Text', text: 'Metadata location' })
  assert.deepEqual([label?.props.size, label?.props.muted], ['sm', true])
  assert.equal(shown.find({ type: 'Input' })?.props.labelHidden, true)
  await shown.press({ type: 'Button', text: 'Save' })
  assert.deepEqual(saved, ['origin/data/metadata'])
  shown.unmount()
  // A refusal goes under the whole line, in the failed tone.
  saved = []
  shown = await draw(() => <TextField label="Metadata location" value="x" error="Not a git ref." dirty={false} saveLabel="Save" onChange={noop} onSave={(value) => saved.push(value)} />)
  const stack = shown.tree()
  assert.ok(stack && typeof stack === 'object' && stack.type === 'Stack')
  assert.deepEqual(stack.children?.map((child) => (typeof child === 'object' && child ? child.type : child)), ['Row', 'Text'])
  assert.equal(shown.find({ type: 'Text', text: 'Not a git ref.' })?.props.tone, 'danger')
  assert.equal(shown.find({ type: 'Input' })?.props.invalid, true)
})

test('labelColumnWidth: the longest label of a group, an upper estimate with slack, and room after it', () => {
  // Wider for a longer label, whatever the order, counted in characters (an accent is one).
  assert.equal(labelColumnWidth(['Staging', 'Development', 'Production']), labelColumnWidth(['Development']))
  assert.equal(labelColumnWidth(['Producción']), labelColumnWidth(['Production']))
  assert.ok(labelColumnWidth(['Development']) > labelColumnWidth(['Staging']))
  assert.equal(labelColumnWidth(['Development']), Math.ceil(11 * LABEL_CHAR_PX + LABEL_SLACK_PX) + LABEL_GAP_PX)
  // An upper estimate: wider than the 8.5 px a character Orca's small text measured, with slack;
  // Development in particular, which broke inside the word at 7.5 px a character.
  assert.ok(LABEL_CHAR_PX >= 9.5 && LABEL_SLACK_PX > 0)
  assert.ok(labelTextWidth(11) >= 11 * 8.5 + 6)
  // A whole number of pixels, as a Box takes, held to the cap: a longer label wraps at its spaces in
  // the column, its longest word well within it; a column is never narrower than a word needs.
  assert.ok(Number.isInteger(labelColumnWidth(['Staging'])))
  assert.ok(labelTextWidth(22) + LABEL_GAP_PX > LABEL_COLUMN_MAX_PX)
  assert.equal(labelColumnWidth(['Ubicación de metadatos', 'Staging']), LABEL_COLUMN_MAX_PX)
  assert.ok(labelTextWidth(longestWord('Ubicación de metadatos')) + LABEL_GAP_PX <= LABEL_COLUMN_MAX_PX)
  assert.equal(labelColumnWidth(['W'.repeat(20)]), labelTextWidth(20) + LABEL_GAP_PX, 'one word past the cap widens the column')
  assert.equal(labelColumnWidth([]), LABEL_GAP_PX)
  // With the column at its cap, a line fits Orca's default right sidebar (350 px) with room for its
  // own padding; the control keeps room for a suffix and its Save.
  assert.ok(LABEL_COLUMN_MAX_PX + 4 + FIELD_MIN_WIDTH <= 320)
  assert.ok(FIELD_MIN_WIDTH >= 144)
  assert.deepEqual([longestWord('Ubicación de metadatos'), longestWord('b2c path'), longestWord('')], [9, 4, 0])
})

test('TextField: a label past the cap wraps at its spaces inside its column, never past it, its longest word whole', async () => {
  const label = 'Ubicación de metadatos'
  const shown = await draw(() => <TextField label={label} value="" dirty={false} saveLabel="Guardar" labelColumn={labelColumnWidth([label])} onChange={noop} onSave={noop} />)
  const line = shown.tree()
  assert.ok(line && typeof line === 'object')
  const column = line.children?.[0]
  assert.ok(column && typeof column === 'object')
  // The column's least width is the cap and so is its most: the label wraps inside it, at a space
  // (it is several words), and a narrow line never overflows sideways past cap plus field.
  assert.deepEqual([column.props?.minWidth, column.props?.maxWidth], [LABEL_COLUMN_MAX_PX, LABEL_COLUMN_MAX_PX])
  const text = shown.find({ type: 'Text', text: label })
  assert.equal(text?.props.truncate, undefined, 'never cut')
  assert.ok(label.includes(' '))
  assert.ok(labelTextWidth(longestWord(label)) <= LABEL_COLUMN_MAX_PX - LABEL_GAP_PX, 'its longest word fits')
})

test('TextField: a group shares one label column; beside the input the label has more room than under it', async () => {
  const fields = ['Development', 'Staging', 'Production']
  const column = labelColumnWidth(fields)
  const shown = await draw(() => (
    <Stack>
      {fields.map((label) => (
        <TextField key={label} label={label} value="" dirty={false} saveLabel="Save" labelColumn={column} onChange={noop} onSave={noop} />
      ))}
    </Stack>
  ))
  const stack = shown.tree()
  assert.ok(stack && typeof stack === 'object')
  const lines = (stack.children ?? []).filter((child) => typeof child === 'object' && child !== null && child.type === 'Row')
  assert.equal(lines.length, 3)
  for (const line of lines) {
    assert.ok(typeof line === 'object' && line !== null)
    // Every input starts at the same place: each label's column is the group's one least width,
    // which keeps LABEL_GAP_PX past the longest label's estimate; under it, the input and Save are
    // parted from the label by the line's gap alone, narrower than between two controls.
    const first = line.children?.[0]
    assert.ok(first && typeof first === 'object')
    assert.equal(first.props?.minWidth, column)
    assert.ok(column - LABEL_GAP_PX >= labelTextWidth(Math.max(...fields.map((field) => field.length))))
    assert.equal(line.props?.gap, CONTROL_GAP)
  }
  const scale: readonly Gap[] = ['none', 'xs', 'sm', 'md', 'lg']
  assert.ok(scale.indexOf(CONTROL_GAP) < scale.indexOf(SECTION_GAP), 'under its label, the input is nearer to it than to the control before')
  // The room kept after the text is a clear one, about the scale's sm: a gap of the line alone would be xs.
  assert.ok(LABEL_GAP_PX >= 8)
  shown.unmount()
})

// ---------------------------------------------------------------------------------------------
// What the new blocks cost toward Orca's limits (`treeCost` of src/panel/panel.tsx)

/** A text of the longest a block's text may be: every text a view draws is held to it. */
const LONGEST = 'W'.repeat(NOTICE_MAX_CHARS)
/** A label of the longest a label, a pill or an action's name may be. */
const LONGEST_LABEL = 'W'.repeat(LABEL_MAX_CHARS)

const noop = () => undefined

function fullRichRow(key: string) {
  return (
    <RichRow
      key={key}
      lead={{ tone: 'busy', label: LONGEST }}
      title={LONGEST}
      subtitle={LONGEST}
      current
      pills={[
        { label: LONGEST_LABEL, tone: 'failed' },
        { label: LONGEST_LABEL, tone: 'attention' }
      ]}
      actions={[
        { icon: 'play', label: LONGEST_LABEL, onPress: noop },
        { icon: 'delete', label: LONGEST_LABEL, onPress: noop }
      ]}
      onPress={noop}
    />
  )
}

function fullPlainRow(key: string) {
  return (
    <PlainRow
      key={key}
      icon="warning"
      title={LONGEST}
      description={LONGEST}
      current
      pills={[
        { label: LONGEST_LABEL, tone: 'failed' },
        { label: LONGEST_LABEL, tone: 'attention' }
      ]}
      onPress={noop}
    />
  )
}

/** What a component draws costs toward Orca's limits, as Orca counts it. */
async function costOf(component: () => OrcaNode): Promise<{ bytes: number; nodes: number }> {
  const shown = await draw(component)
  const cost = treeCost(shown.tree())
  shown.unmount()
  return cost
}

test('each new block, with its longest texts, costs what it is held to: a rich row 19 nodes, a plain row 12', async () => {
  const rich = await costOf(() => fullRichRow('one'))
  assert.equal(rich.nodes, RICH_ROW_NODES, `rich row: ${rich.nodes} nodes`)
  // S11 measured 16 with a link title and the pills under it; the line holding the title and its
  // pills is one more, and the list and list item that open the row, in place of the link, two more.
  assert.equal(RICH_ROW_NODES, 19)
  assert.ok(rich.nodes <= RICH_ROW_MAX_NODES, `today's fullest rich row, ${rich.nodes} nodes, is within the ceiling`)
  // A plain row is drawn in its list, which costs one node of its own.
  const list = await costOf(() => <PlainList label={LONGEST_LABEL}>{fullPlainRow('one')}</PlainList>)
  assert.equal(list.nodes - 1, PLAIN_ROW_NODES, `plain row: ${list.nodes - 1} nodes`)
  // S11 measured 6 for Orca's list item with its title and description as props and the pills
  // under them; the title's line (the title in its box, the pills held together) and the
  // description drawn in the item make it 12.
  assert.equal(PLAIN_ROW_NODES, 12)
  // A row with an action of its own, with two pills and a time: the action takes the description's
  // place, so it costs no more. A row is pressed or holds an action, never both.
  const acted = await costOf(() => (
    <PlainList label={LONGEST_LABEL}>
      <PlainRow
        title={LONGEST}
        at={0}
        pills={[
          { label: LONGEST_LABEL, tone: 'failed' },
          { label: LONGEST_LABEL, tone: 'attention' }
        ]}
        current
        action={{ icon: 'delete', label: LONGEST_LABEL, onPress: noop }}
      />
    </PlainList>
  ))
  assert.ok(acted.nodes - 1 <= PLAIN_ROW_NODES, `plain row with an action: ${acted.nodes - 1} nodes`)
  // @ts-expect-error a pressed row holds no other control
  void (<PlainRow title="x" onPress={noop} action={{ icon: 'delete', label: 'x', onPress: noop }} />)
  // @ts-expect-error the action takes the description's place
  void (<PlainRow title="x" description="y" action={{ icon: 'delete', label: 'x', onPress: noop }} />)
  const header = await costOf(() => (
    <ViewHeader
      title={LONGEST}
      subtitle={LONGEST}
      actions={[
        { icon: 'refresh', label: LONGEST_LABEL, onPress: noop },
        { icon: 'settings', label: LONGEST_LABEL, onPress: noop }
      ]}
    />
  ))
  const section = await costOf(() => (
    <Section title={LONGEST_LABEL} count={MAX_ROWS} open onOpenChange={noop}>
      {null}
    </Section>
  ))
  const beside = await costOf(() => (
    <Control label={LONGEST_LABEL} beside error={LONGEST}>
      {LONGEST}
    </Control>
  ))
  const above = await costOf(() => (
    <Control label={LONGEST_LABEL} error={LONGEST}>
      {null}
    </Control>
  ))
  const field = await costOf(() => <TextField label={LONGEST_LABEL} value={LONGEST} error={LONGEST} dirty saveLabel={LONGEST_LABEL} onChange={noop} onSave={noop} />)
  // Their own cost, whatever they hold: a header 9 nodes, a section 2, a control 8 beside and 5
  // above (its label and its refusal), a text field 12 with its refusal (its label in a column).
  assert.deepEqual([header.nodes, section.nodes, beside.nodes, above.nodes, field.nodes], [9, 2, 8, 5, 12])
  for (const [name, cost] of Object.entries({ rich, list, header, section, beside, above, field })) assert.ok(cost.bytes < 2048, `${name}: ${cost.bytes} bytes`)
})

test('one growing list of rich rows at their ceiling, a full plain list and a short fixed one fit a view, and a second growing rich list would not', async () => {
  const rows = (row: (key: string) => OrcaNode) => Array.from({ length: MAX_ROWS }, (_, i) => row(`r${i}`))
  const rich = await costOf(() => <Stack gap="xs">{rows(fullRichRow)}</Stack>)
  assert.equal(rich.nodes, 1 + MAX_ROWS * RICH_ROW_NODES, `${rich.nodes} nodes`)
  const plain = await costOf(() => <PlainList label={LONGEST_LABEL}>{rows(fullPlainRow)}</PlainList>)
  assert.equal(plain.nodes, 1 + MAX_ROWS * PLAIN_ROW_NODES, `${plain.nodes} nodes`)
  // A rich row at the ceiling, costing as many bytes per node as today's fullest one.
  const perRow = { nodes: RICH_ROW_MAX_NODES, bytes: Math.ceil(((rich.bytes / MAX_ROWS) * RICH_ROW_MAX_NODES) / RICH_ROW_NODES) }
  const ceiling = { nodes: 1 + MAX_ROWS * perRow.nodes, bytes: MAX_ROWS * perRow.bytes }
  // A short fixed list of rich rows, as the setup view's four environments and six pieces, at the
  // ceiling too.
  const fixed = { nodes: 1 + 10 * perRow.nodes, bytes: 10 * perRow.bytes }
  // The most a view may draw at once: one growing list of rich rows at the ceiling, a full plain
  // list and the short fixed one.
  const fullest = { nodes: 1 + ceiling.nodes + plain.nodes + fixed.nodes, bytes: ceiling.bytes + plain.bytes + fixed.bytes }
  // 4,284 nodes: rich rows at 30 would make it 4,504, past the budget, so the ceiling is 28.
  assert.equal(fullest.nodes, 4284)
  assert.equal(RICH_ROW_MAX_NODES, 28)
  assert.ok(fullest.nodes <= VIEW_BUDGET.nodes && fullest.bytes <= VIEW_BUDGET.bytes, `${fullest.nodes} nodes, ${fullest.bytes} bytes`)
  // A second growing list of rich rows at the ceiling would not fit: why a view draws one at most.
  assert.ok(fullest.nodes + ceiling.nodes > VIEW_BUDGET.nodes, `${fullest.nodes + ceiling.nodes} nodes`)
})

test('the old blocks are gone: ui.tsx exports none, and no module of src/ names one', () => {
  const removed = ['Group', 'LabelledRow', 'ListRow']
  const exported = Object.keys(ui)
  for (const name of removed) assert.ok(!exported.includes(name), `ui.tsx still exports ${name}`)
  const root = join(import.meta.dirname, '..')
  const offenders: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry.name)) {
        const text = readFileSync(path, 'utf8')
        // An import of one from the blocks, or one drawn as an element.
        for (const name of removed) {
          const imported = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'[./]*(panel/)?ui'`)
          if (imported.test(text) || new RegExp(`<${name}[\\s/>]`).test(text)) offenders.push(`${relative(root, path).split(sep).join('/')}: ${name}`)
        }
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [])
})
