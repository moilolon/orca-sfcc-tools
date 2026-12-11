// The debugger piece's view, listed in src/panel/sections.ts: a header; the session and its state,
// with start or stop beside it; while a request is halted, continue and step, its threads, call
// stack (with *Add breakpoint here* for the frame shown), scopes and variables (read when opened,
// never kept) and an expression to evaluate; and the breakpoints of the debugged workspace, each
// opened in the editor or removed. Breakpoints are set in the editor (src/pieces/editor/debug/).
// Built only from src/panel/ui.tsx and Orca's components. Every text that came from b2c was masked
// by the worker; this view never sees a host or an absolute path.
import { atom, Box, Button, Collapsible, IconButton, Input, read, Row, set, Stack, Text, Tree, type OrcaNode, type PanelContext, type TreeItem } from 'orca'
import { t, wordError } from '../../core/i18n'
import type { PanelSection } from '../../core/piece'
import { plugin } from '../../panel/bridge'
import { openSetup } from '../../panel/navigation'
import {
  Actions,
  Control,
  Empty,
  ErrorState,
  folding,
  MAX_ROWS,
  memo,
  Notice,
  NoticeLine,
  PAGE_SIZE,
  PlainList,
  PlainRow,
  Section,
  ShowMore,
  StateBadge,
  ViewHeader,
  VIEW_GAP,
  type FoldedSections,
  type StateTone
} from '../../panel/ui'
import { messages, type MessageKey } from './i18n'
import type { BreakpointView, DebuggerState, Frame, SessionStatus, StepKind, Thread } from './protocol'

const state = atom<DebuggerState | null>(null)
/** The code of the last request that failed; the next one that succeeds clears it. */
const problem = atom<string | null>(null)
const busy = atom(false)
const frameId = atom<number | null>(null)
/** The variables read so far, by tree key; dropped when the request moves on. */
type VariableNode = { label: string; description?: string; reference: number; children?: string[] }
const nodes = atom<Record<string, VariableNode>>({})
const scopes = atom<string[] | null>(null)
const expanded = atom<string[]>([])
const expression = atom('')
const result = atom<string | null>(null)
/** How many breakpoints are drawn: a long list is paged. */
const shownBreakpoints = atom(PAGE_SIZE)
/** The breakpoint pressed (`<path>:<line>`), whose actions show under the list; kept, so a scenario can press one. */
const pickedBreakpoint = atom<string | null>('debuggerBreakpoint', null, { persist: 'plugin' })
/** The sections folded away, by name; kept, so a scenario can fold one. */
const folded: FoldedSections = atom<Readonly<Record<string, boolean>>>('debuggerFolded', {}, { persist: 'plugin' })
/** Which halt the variables belong to: thread and top frame. */
let haltKey = ''
let locale = 'en'

/** At most this many children of a scope or variable are drawn. */
export const MAX_CHILDREN = 200
/** At most this much of a value is drawn; the rest is cut. */
const MAX_VALUE = 400

const STATUS: Record<SessionStatus, { key: MessageKey; tone: StateTone; hint?: MessageKey }> = {
  idle: { key: 'status.idle', tone: 'off' },
  connecting: { key: 'status.connecting', tone: 'busy', hint: 'hint.connecting' },
  attached: { key: 'status.attached', tone: 'ok', hint: 'hint.attached' },
  halted: { key: 'status.halted', tone: 'attention', hint: 'hint.halted' },
  ended: { key: 'status.ended', tone: 'off' },
  failed: { key: 'status.failed', tone: 'failed' }
}

function text(key: MessageKey, vars?: Record<string, string | number>): string {
  return t(messages, locale, key, vars)
}

/** A code worded: the piece's own `reason.*` text, else core's error text. */
export function wordReason(at: string, code: string): string {
  const key = `reason.${code}`
  return key in messages.en ? t(messages, at, key as MessageKey) : wordError(at, code)
}

function codeOf(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'action_failed'
}

const isRunning = (status: SessionStatus) => status === 'connecting' || status === 'attached' || status === 'halted'

/** Runs a request; its failure is kept as `problem`, its success clears it. */
async function act<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    const answer = await work()
    set(problem, null)
    return answer
  } catch (error) {
    set(problem, codeOf(error))
    return undefined
  }
}

function resetVariables(): void {
  set(nodes, {})
  set(scopes, null)
  set(expanded, [])
  set(result, null)
}

/** The last state as JSON, so a post that changes nothing draws nothing. */
let lastJson = ''

/** A new state from the worker: on a new halt, the top frame is picked and its scopes read. */
function apply(next: DebuggerState): void {
  const json = JSON.stringify(next)
  if (json === lastJson) return
  lastJson = json
  set(state, next)
  const key = next.status === 'halted' && next.frames.length > 0 ? `${next.threadId}:${next.frames[0].id}:${next.frames[0].line}` : ''
  if (key === haltKey) return
  haltKey = key
  resetVariables()
  set(frameId, key ? next.frames[0].id : null)
  if (key) void loadScopes(next.frames[0].id)
}

async function refresh(): Promise<void> {
  const answer = await act(() => plugin.request('debugger.state', {}))
  if (answer) apply(answer)
}

async function start(): Promise<void> {
  set(busy, true)
  const answer = await act(() => plugin.request('debugger.start', {}))
  if (answer) apply(answer)
  set(busy, false)
}

async function stop(): Promise<void> {
  set(busy, true)
  const answer = await act(() => plugin.request('debugger.stop', {}, { timeoutMs: 60_000 }))
  if (answer) apply(answer)
  set(busy, false)
}

async function step(kind: StepKind): Promise<void> {
  const answer = await act(() => plugin.request('debugger.step', { kind }))
  if (answer) apply(answer)
}

async function setLines(path: string, lines: number[]): Promise<void> {
  const answer = await act(() => plugin.request('debugger.setBreakpoints', { path, lines }))
  if (answer) apply(answer)
}

/** Sets or removes one breakpoint, leaving the file's others as they are. */
async function toggleBreakpoint(path: string, line: number, on: boolean): Promise<void> {
  const answer = await act(() => plugin.request('debugger.breakpoint', { path, line, on }))
  if (answer) apply(answer)
}

async function clearAll(): Promise<void> {
  const answer = await act(() => plugin.request('debugger.clearBreakpoints', {}))
  if (answer) apply(answer)
}

async function open(input: { frameId?: number; path?: string; line?: number }): Promise<void> {
  await act(() => plugin.request('debugger.open', input))
}

async function selectThread(thread: Thread): Promise<void> {
  const stackFrames = await act(() => plugin.request('debugger.stack', { threadId: thread.id }))
  if (!stackFrames) return
  resetVariables()
  const top = stackFrames[0]
  set(frameId, top ? top.id : null)
  if (top) void loadScopes(top.id)
}

async function selectFrame(frame: Frame): Promise<void> {
  if (read(frameId) !== frame.id) {
    resetVariables()
    set(frameId, frame.id)
    void loadScopes(frame.id)
  }
  if (frame.path) await open({ frameId: frame.id })
}

function cutValue(value: string): string {
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value
}

async function loadScopes(id: number): Promise<void> {
  const answer = await act(() => plugin.request('debugger.variables', { frameId: id }))
  if (!answer || read(frameId) !== id) return
  const next: Record<string, VariableNode> = {}
  const keys = answer.map((scope, i) => {
    const key = `f${id}/${i}`
    next[key] = { label: scope.name, reference: scope.reference }
    return key
  })
  set(nodes, next)
  set(scopes, keys)
}

/** Opening a scope or a variable reads its children, once; closing it only folds it. */
async function toggle(key: string, isOpen: boolean): Promise<void> {
  const list = read(expanded)
  set(expanded, isOpen ? [...list.filter((each) => each !== key), key] : list.filter((each) => each !== key))
  const node = read(nodes)[key]
  if (!isOpen || !node || node.children || node.reference <= 0) return
  const answer = await act(() => plugin.request('debugger.variables', { reference: node.reference }))
  if (!answer) return
  const current = { ...read(nodes) }
  if (!current[key]) return
  // A scope or an array of thousands: the first MAX_CHILDREN are drawn, then one item that says how
  // many more there are, so opening it never takes the view past its budget.
  const children = answer.slice(0, MAX_CHILDREN).map((variable, i) => {
    const child = `${key}/${i}`
    current[child] = { label: variable.name, description: cutValue(variable.value), reference: variable.reference }
    return child
  })
  if (answer.length > MAX_CHILDREN) {
    const rest = `${key}/more`
    current[rest] = { label: text('moreVariables', { count: answer.length - MAX_CHILDREN }), reference: 0 }
    children.push(rest)
  }
  current[key] = { ...current[key], children }
  set(nodes, current)
}

async function evaluate(): Promise<void> {
  const value = read(expression).trim()
  if (!value) return
  // No frame picked (halted with no frames read yet): `frameId` is left out, never sent as undefined.
  const id = read(frameId)
  const answer = await act(() => plugin.request('debugger.evaluate', id === null ? { expression: value } : { expression: value, frameId: id }))
  set(result, answer ? cutValue(answer.result) : null)
}

/** The tree items under `keys`, as far as they were read. */
function treeItems(keys: readonly string[], all: Record<string, VariableNode>, open: ReadonlySet<string>, depth = 0): TreeItem[] {
  return keys.flatMap((key): TreeItem[] => {
    const node = all[key]
    if (!node) return []
    const item: TreeItem = { key, label: node.label, description: node.description }
    // Only an open item carries its children: what was read and folded again sends nothing. Orca
    // nests a Tree 16 deep at most.
    if (node.children && open.has(key) && depth < 15) return [{ ...item, children: treeItems(node.children, all, open, depth + 1) }]
    return [{ ...item, hasChildren: node.reference > 0 }]
  })
}

/**
 * Each path as short as it can be told apart from the other files with breakpoints: `Page.js`,
 * or `app_one/…/Page.js` when two cartridges have one.
 */
export function shortNames(paths: readonly string[]): Record<string, string> {
  const names: Record<string, string> = {}
  for (const path of paths) {
    const parts = path.split('/')
    let take = 1
    while (take < parts.length && paths.some((other) => other !== path && other.split('/').slice(-take).join('/') === parts.slice(-take).join('/'))) take += 1
    // The part that tells it apart, then the file's own name: `app_one/…/Page.js`.
    names[path] = take <= 2 ? parts.slice(-take).join('/') : `${parts[parts.length - take]}/…/${parts[parts.length - 1]}`
  }
  return names
}

/**
 * The short names of the files with breakpoints, computed again only when the breakpoints change:
 * `shortNames` compares every path with every other, and a draw never pays for it twice.
 */
const breakpointNames = memo(
  () => [read(state)?.breakpoints],
  () => shortNames((read(state)?.breakpoints ?? []).map((file) => file.path))
)

function verifiedOf(verified: boolean | null): { tone: StateTone; note: MessageKey } {
  if (verified === true) return { tone: 'ok', note: 'verified' }
  if (verified === false) return { tone: 'attention', note: 'notVerified' }
  return { tone: 'off', note: 'saved' }
}

/** The lines of `path` that hold a breakpoint now. */
function breakpointLines(current: DebuggerState, path: string): number[] {
  return current.breakpoints.find((file) => file.path === path)?.lines.map((each) => each.line) ?? []
}

/** The line under a list cut at `MAX_ROWS` that says how many more were not drawn. */
function NotShown({ total }: { total: number }) {
  if (total <= MAX_ROWS) return null
  return (
    <Text size="sm" muted>
      {text('notShown', { count: total - MAX_ROWS })}
    </Text>
  )
}

// ---------------------------------------------------------------------------------------------
// The session and a halted request

function SessionPart({ current, working }: { current: DebuggerState; working: boolean }) {
  const status = STATUS[current.status]
  const ready = current.sandbox === 'ready'
  return (
    <Section title={text('session')} {...folding(folded, 'session')}>
      <Control label={text('stateLabel')} beside>
        <StateBadge tone={status.tone}>{text(status.key)}</StateBadge>
      </Control>
      {status.hint ? (
        <Text size="sm" muted>
          {text(status.hint)}
        </Text>
      ) : null}
      {ready ? null : <NoticeLine tone="attention" text={text('sandboxNotReady')} action={{ label: text('openSetup'), icon: 'settings', onPress: openSetup }} />}
      {current.status === 'failed' ? (
        <Stack gap="xs">
          <ErrorState
            title={text('failedTitle')}
            message={wordReason(locale, current.reason ?? 'start_failed')}
            retryLabel={ready ? text('retry') : undefined}
            onRetry={ready ? () => void start() : undefined}
            busy={working}
          />
          {current.message ? (
            <Collapsible title={text('details')}>
              <Text size="sm" muted>
                {current.message}
              </Text>
            </Collapsible>
          ) : null}
        </Stack>
      ) : current.status === 'ended' && current.reason ? (
        <NoticeLine tone="off" text={[wordReason(locale, current.reason), current.message ?? ''].filter(Boolean).join(' ')} />
      ) : null}
      {isRunning(current.status) ? (
        <Actions>
          <Button size="xs" variant="outline" icon="stop" disabled={working} onPress={() => void stop()}>
            {text('stop')}
          </Button>
        </Actions>
      ) : current.status === 'failed' ? null : (
        <Actions>
          <Button size="xs" variant="solid" icon="bug" tooltip={text('startTooltip')} disabled={working || !ready} onPress={() => void start()}>
            {text('start')}
          </Button>
        </Actions>
      )}
    </Section>
  )
}

function Paused() {
  return (
    <Section title={text('paused')} {...folding(folded, 'paused')}>
      <Row align="center" gap="xs" wrap>
        <Button size="xs" variant="solid" icon="play" tooltip={text('continueTooltip')} onPress={() => void step('continue')}>
          {text('continue')}
        </Button>
        <IconButton icon="next" size="sm" variant="outline" label={text('stepOver')} onPress={() => void step('over')} />
        <IconButton icon="expand" size="sm" variant="outline" label={text('stepIn')} onPress={() => void step('in')} />
        <IconButton icon="collapse" size="sm" variant="outline" label={text('stepOut')} onPress={() => void step('out')} />
      </Row>
    </Section>
  )
}

/** The threads, when there are several: a halted one's row shows its stack. */
function Threads({ current }: { current: DebuggerState }) {
  if (current.threads.length < 2) return null
  return (
    <Section title={text('threads')} count={current.threads.length} {...folding(folded, 'threads')}>
      <PlainList label={text('threads')}>
        {current.threads.slice(0, MAX_ROWS).map((thread) => (
          <PlainRow
            key={`thread-${thread.id}`}
            title={thread.name}
            pills={[{ label: text(thread.halted ? 'threadHalted' : 'threadRunning'), tone: thread.halted ? 'attention' : 'busy' }]}
            current={thread.id === current.threadId}
            disabled={!thread.halted}
            onPress={thread.halted ? () => void selectThread(thread) : undefined}
          />
        ))}
      </PlainList>
      <NotShown total={current.threads.length} />
    </Section>
  )
}

/** The call stack: a frame's row shows its variables and opens its file; the frame shown takes a breakpoint. */
function CallStack({ current }: { current: DebuggerState }) {
  const selected = read(frameId)
  const shown = current.frames.find((frame) => frame.id === selected) ?? null
  const marked = shown !== null && shown.path !== null && breakpointLines(current, shown.path).includes(shown.line)
  return (
    <Section title={text('callStack')} count={current.frames.length} {...folding(folded, 'stack')}>
      {current.frames.length === 0 ? (
        <Text size="sm" muted>
          {text('noFrames')}
        </Text>
      ) : (
        <PlainList label={text('callStack')}>
          {current.frames.slice(0, MAX_ROWS).map((frame) => (
            <PlainRow key={`frame-${frame.id}`} title={frame.name || frame.file} description={`${frame.file}:${frame.line}`} current={frame.id === selected} onPress={() => void selectFrame(frame)} />
          ))}
        </PlainList>
      )}
      <NotShown total={current.frames.length} />
      {shown ? (
        <Actions>
          <Button
            size="xs"
            variant="outline"
            icon="flag"
            disabled={shown.path === null || marked}
            onPress={() => (shown.path !== null ? void toggleBreakpoint(shown.path, shown.line, true) : undefined)}
          >
            {text(marked ? 'bpHere' : 'addHere')}
          </Button>
        </Actions>
      ) : null}
    </Section>
  )
}

function Variables() {
  const keys = read(scopes)
  const all = read(nodes)
  return (
    <Section title={text('variables')} {...folding(folded, 'variables')}>
      {keys === null ? null : keys.length === 0 ? (
        <Text size="sm" muted>
          {text('noScopes')}
        </Text>
      ) : (
        <Tree label={text('variables')} items={treeItems(keys, all, new Set(read(expanded)))} expanded={read(expanded)} maxHeight="md" onToggle={(item) => void toggle(item.key, item.expanded)} />
      )}
    </Section>
  )
}

function Evaluate() {
  const answer = read(result)
  return (
    <Section title={text('evaluate')} {...folding(folded, 'evaluate')}>
      <Row align="center" gap="xs">
        <Box grow minWidth={0}>
          <Input
            label={text('expression')}
            labelHidden
            placeholder={text('expressionPlaceholder')}
            value={read(expression)}
            maxLength={2000}
            onChange={(value) => set(expression, value)}
            onSubmit={() => void evaluate()}
          />
        </Box>
        <IconButton icon="play" size="sm" variant="outline" label={text('evaluate')} disabled={!read(expression).trim()} onPress={() => void evaluate()} />
      </Row>
      {answer === null ? null : <Text size="sm">{answer}</Text>}
    </Section>
  )
}

/** A breakpoint's key in the list: its file and its line. */
function breakpointKey(path: string, line: number): string {
  return `${path}:${line}`
}

/**
 * The debugged workspace's breakpoints, a row each: its file's short name and its line, its path
 * under them, whether the session set it. A row pressed shows its actions under the list: open
 * its file in the editor at that line, or remove it. They are set in the editor; *Remove all
 * breakpoints* is the section's last line, with the breakpoints it removes, never in the header,
 * where it would read as ending the session.
 */
function Breakpoints({ current }: { current: DebuggerState }) {
  const files = current.breakpoints
  const names = breakpointNames()
  const rows = files.flatMap((file) => file.lines.map((each) => ({ file, line: each.line, verified: each.verified })))
  const shown = read(shownBreakpoints)
  const picked = read(pickedBreakpoint)
  const chosen = rows.find((row) => breakpointKey(row.file.path, row.line) === picked) ?? null
  return (
    <Section title={text('breakpoints')} count={rows.length} {...folding(folded, 'breakpoints')}>
      {files.length === 0 ? (
        <Empty title={text('noBreakpointsTitle')} guidance={text('noBreakpointsBody')} icon="flag" />
      ) : (
        <PlainList label={text('breakpoints')}>
          {rows.slice(0, shown).map(({ file, line, verified }) => {
            const { tone, note } = verifiedOf(verified)
            const key = breakpointKey(file.path, line)
            return (
              <PlainRow
                key={`bp-${key}`}
                title={`${names[file.path] ?? file.path}:${line}`}
                description={file.path}
                pills={[{ label: text(note), tone }]}
                current={key === picked}
                onPress={() => set(pickedBreakpoint, key === picked ? null : key)}
              />
            )
          })}
        </PlainList>
      )}
      <ShowMore
        shown={shown}
        total={rows.length}
        label={(left) => text('showMore', { count: left })}
        capped={(left) => text('notShown', { count: left })}
        onPress={() => set(shownBreakpoints, shown + PAGE_SIZE)}
      />
      {chosen ? <BreakpointActions file={chosen.file} line={chosen.line} /> : null}
      {rows.length > 0 ? (
        <Actions>
          <Button size="xs" variant="ghost" icon="delete" onPress={() => void clearAll()}>
            {text('removeAll')}
          </Button>
        </Actions>
      ) : null}
    </Section>
  )
}

/** What the breakpoint pressed can do: open its file in the editor at its line, or go. */
function BreakpointActions({ file, line }: { file: BreakpointView; line: number }) {
  return (
    <Actions>
      <Button size="xs" variant="outline" icon="open-external" onPress={() => void open({ path: file.path, line })}>
        {text('openInEditor')}
      </Button>
      <Button
        size="xs"
        variant="ghost"
        icon="delete"
        onPress={() => {
          set(pickedBreakpoint, null)
          void setLines(
            file.path,
            file.lines.map((each) => each.line).filter((each) => each !== line)
          )
        }}
      >
        {text('remove')}
      </Button>
    </Actions>
  )
}

function View({ current }: { current: DebuggerState }): OrcaNode {
  if (current.workspace === 'none') return <Empty title={text('noWorkspaceTitle')} guidance={text('noWorkspaceBody')} icon="bug" />
  if (current.workspace === 'remote') return <Empty title={text('remoteWorkspaceTitle')} guidance={text('remoteWorkspaceBody')} icon="bug" />
  const failure = read(problem)
  const halted = current.status === 'halted'
  return (
    <Stack gap={VIEW_GAP}>
      <ViewHeader title={text('title')} />
      {failure ? <Notice tone="failed" title={text('requestFailed')} detail={wordReason(locale, failure)} action={{ label: text('dismiss'), icon: 'close', onPress: () => set(problem, null) }} /> : null}
      <SessionPart current={current} working={read(busy)} />
      {halted ? <Paused /> : null}
      {halted ? <Threads current={current} /> : null}
      {halted ? <CallStack current={current} /> : null}
      {halted ? <Variables /> : null}
      {halted ? <Evaluate /> : null}
      <Breakpoints current={current} />
    </Stack>
  )
}

export const section: PanelSection = {
  id: 'debugger',
  icon: 'bug',
  title: (at) => t(messages, at, 'title'),
  delivered: true,
  hasView: true,
  setup(ctx: PanelContext) {
    haltKey = ''
    lastJson = ''
    ctx.subscriptions.push(plugin.on('debugger.state', (next) => apply(next)))
    void refresh()
  },
  render(at) {
    locale = at
    const current = read(state)
    return current ? <View current={current} /> : null
  },
  reset: resetView
}

/**
 * Closes whatever is open in the view: the open variables (read again folded, from the frame
 * shown), the pages of breakpoints drawn and the breakpoint pressed. The breakpoints themselves
 * stay.
 */
export function resetView(): void {
  set(shownBreakpoints, PAGE_SIZE)
  set(pickedBreakpoint, null)
  const frame = read(frameId)
  resetVariables()
  if (frame !== null) void loadScopes(frame)
}
