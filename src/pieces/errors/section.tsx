// The errors piece's half of the panel, listed in src/panel/sections.ts: a header, the environment
// picked with *Read now* beside it, then a rich row per error not yet marked (new) and, folded, a
// plain row per error marked (seen): its first line, its count, when it was last seen. Pressing
// one opens its detail in place of the list, with a way back and its actions in its header: its
// message with what masking put in place of a value drawn as code, its state, count and times, the
// fields of its first line, and its stack trace as frames, each one that is a file of the
// workspace with an action to open it and *Add breakpoint here*. The environments' own state is on
// the panel's status line; this view only says when the one picked cannot be read.
//
// What it shows comes from the worker already masked: the normalised first line, its fields, the
// logger and the top frames of each signature. Never a host, a local path or a raw log entry.
import { atom, Box, Button, Code, env, IconButton, read, RelativeTime, Row, Select, Stack, Text, update, type OrcaNode, type PanelContext } from 'orca'
import { plugin } from '../../panel/bridge'
import { t, wordError } from '../../core/i18n'
import { ROLES, isRole, type Role } from '../../core/instances'
import type { PanelSection } from '../../core/piece'
import { openSetup } from '../../panel/navigation'
import {
  Control,
  Empty,
  ErrorState,
  folding,
  MaskedText,
  Notice,
  NoticeLine,
  PAGE_SIZE,
  PlainList,
  PlainRow,
  RichRow,
  Section,
  ShowMore,
  StateBadge,
  ViewHeader,
  VIEW_GAP,
  type FoldedSections,
  type IconAction
} from '../../panel/ui'
import { messages, openFailureKey, ROLE_KEYS, type ErrorsMessageKey } from './i18n'
import { isOlderAnswer, type ErrorFrame, type ErrorRow, type RoleErrors } from './protocol'

/** The environment picked, kept across runs of the plugin. */
const pickedRole = atom<string>('errorsRole', 'sandbox', { persist: 'plugin' })
/** The error whose detail is open, by its signature (a hash, nothing of the log); null for the list. */
const openError = atom<string | null>('errorsDetail', null, { persist: 'plugin' })
/** The last answer for each environment. */
const answers = atom<Partial<Record<Role, RoleErrors>>>({})
/** The code of a request that failed, per environment; the next good answer clears it. */
const failures = atom<Partial<Record<Role, string>>>({})
/** What is being sent now (`refresh`, `mark:<signature>`, `forget:<signature>`), so its button waits. */
const pending = atom<string | null>(null)
/** Why the last frame pressed did not open, worded when drawn. */
const openProblem = atom<string | null>(null)
/** What the last *Add breakpoint here* did: the file's name and line, or why it failed. */
const breakpointNote = atom<{ ok: boolean; text: string } | null>(null)
/** The sections folded away, by name: the seen errors until the person opens them. Kept, so a scenario can open one. */
const folded: FoldedSections = atom<Readonly<Record<string, boolean>>>('errorsFolded', { seen: true }, { persist: 'plugin' })
/** How many new and seen rows are drawn: a long list is paged. */
const shownNew = atom(PAGE_SIZE)
const shownSeen = atom(PAGE_SIZE)
/** Each environment's last answer as JSON, so an answer that changes nothing draws nothing. */
const lastJson: Partial<Record<Role, string>> = {}

function text(locale: string, key: ErrorsMessageKey, vars?: Record<string, string | number>): string {
  return t(messages, locale, key, vars)
}

function codeOf(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'action_failed'
}

function currentRole(): Role {
  const role = read(pickedRole)
  return isRole(role) ? role : 'sandbox'
}

/** Keeps an answer, unless it shows an older state than the one kept: answers can cross. */
function keep(role: Role, answer: RoleErrors): void {
  if (isOlderAnswer(answer, read(answers)[role])) return
  const json = JSON.stringify(answer)
  if (lastJson[role] !== json) {
    lastJson[role] = json
    update(answers, (previous) => ({ ...previous, [role]: answer }))
  }
  if (read(failures)[role] !== undefined) update(failures, (previous) => ({ ...previous, [role]: undefined }))
}

function fail(role: Role, error: unknown): void {
  update(failures, (previous) => ({ ...previous, [role]: codeOf(error) }))
}

async function load(role: Role): Promise<void> {
  try {
    keep(role, await plugin.request('errors.list', { role }))
  } catch (error) {
    fail(role, error)
  }
}

/** Sends one action and keeps its answer; `name` marks its button as waiting meanwhile. */
async function act(role: Role, name: string, send: () => Promise<RoleErrors>): Promise<void> {
  update(pending, () => name)
  try {
    keep(role, await send())
  } catch (error) {
    fail(role, error)
  } finally {
    update(pending, () => null)
  }
}

function refresh(role: Role): Promise<void> {
  // The worker answers at once, reading; `errors.changed` brings the list once the read ended.
  return act(role, 'refresh', () => plugin.request('errors.refresh', { role }))
}

function mark(role: Role, signatures: string[], name: string): Promise<void> {
  return act(role, name, () => plugin.request('errors.mark', { role, signatures }))
}

async function forget(role: Role, signature: string): Promise<void> {
  await act(role, `forget:${signature}`, () => plugin.request('errors.forget', { role, signature }))
  // A forgotten error is gone from the list: its detail closes with it.
  if (read(openError) === signature) update(openError, () => null)
}

async function openFrame(role: Role, signature: string, frame: number): Promise<void> {
  update(openProblem, () => null)
  try {
    const result = await plugin.request('errors.open', { role, signature, frame })
    if (!result.opened) update(openProblem, () => result.reason ?? 'action_failed')
  } catch (error) {
    update(openProblem, () => codeOf(error))
  }
}

/** Puts a breakpoint on a frame's line, in the debugger's store of breakpoints. */
async function addBreakpoint(locale: string, frame: ErrorFrame): Promise<void> {
  if (!frame.path || frame.line === null) return
  update(breakpointNote, () => null)
  const name = `${fileName(frame.path)}:${frame.line}`
  try {
    await plugin.request('debugger.breakpoint', { path: frame.path, line: frame.line, on: true })
    update(breakpointNote, () => ({ ok: true, text: text(locale, 'breakpointAdded', { name }) }))
  } catch {
    // The debugger words why in its own view; here, only that it did not happen.
    update(breakpointNote, () => ({ ok: false, text: text(locale, 'breakpointFailed') }))
  }
}

function pick(value: string): void {
  if (!isRole(value)) return
  update(pickedRole, () => value)
  update(shownNew, () => PAGE_SIZE)
  update(shownSeen, () => PAGE_SIZE)
  update(openError, () => null)
  update(openProblem, () => null)
  update(breakpointNote, () => null)
  void load(value)
}

function showError(signature: string | null): void {
  update(openError, () => signature)
  update(openProblem, () => null)
  update(breakpointNote, () => null)
}

/** A moment as the person's locale writes a date and time, in their time zone. */
function formatTime(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
  } catch {
    return new Date(at).toISOString()
  }
}

/** The last part of a script's path: the name a person recognises. */
function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/** The first frame that is a file of the workspace, and its index: where *Open file* goes. */
function topOpenable(row: ErrorRow): { frame: ErrorFrame; index: number } | null {
  const index = row.frames.findIndex((frame) => frame.openable)
  return index < 0 ? null : { frame: row.frames[index], index }
}

// ---------------------------------------------------------------------------------------------
// The list

/**
 * A row's title: its first line; a service entry with no pair found has none, and is then named by
 * its logger, or with neither by a fixed label.
 */
function rowTitle(row: Pick<ErrorRow, 'message' | 'logger'>, locale: string): string {
  return row.message || row.logger || text(locale, 'serviceEntry')
}

/** A new error: its first line (the row opens its detail), when it was last seen and its count on that line, and *Mark seen*. */
function NewErrorRow({ row, role, locale, busy }: { row: ErrorRow; role: Role; locale: string; busy: string | null }) {
  return (
    <RichRow
      title={rowTitle(row, locale)}
      at={row.lastSeen}
      pills={[{ label: text(locale, 'times', { count: row.count }), tone: 'attention' }]}
      actions={[{ icon: 'check', label: text(locale, 'mark'), disabled: busy !== null, onPress: () => mark(role, [row.signature], `mark:${row.signature}`) }]}
      onPress={() => showError(row.signature)}
    />
  )
}

/** A seen error: read more than acted on, the whole row opens its detail; when it was last seen on its first line, as a new one's is. */
function SeenErrorRow({ row, locale }: { row: ErrorRow; locale: string }) {
  return (
    <PlainRow
      title={rowTitle(row, locale)}
      at={row.lastSeen}
      pills={[{ label: text(locale, 'times', { count: row.count }), tone: 'off' }]}
      onPress={() => showError(row.signature)}
    />
  )
}

/** When the environment was last read, and whether it is read on a timer, in one muted line. */
function ReadLine({ answer, locale }: { answer: RoleErrors; locale: string }) {
  const timer = answer.role === 'sandbox' && answer.intervalMinutes > 0 ? text(locale, 'timerEvery', { minutes: answer.intervalMinutes }) : text(locale, 'byHand')
  return (
    <Text size="sm" muted truncate>
      {answer.lastRead === null ? text(locale, 'neverRead') : text(locale, 'readAt')} {answer.lastRead === null ? null : <RelativeTime at={answer.lastRead} format="short" />}
      {` · ${timer}`}
    </Text>
  )
}

/** The new errors as rich rows (the one list of them that grows), the seen ones as plain rows, folded. */
function ErrorsList({ answer, role, locale, busy }: { answer: RoleErrors; role: Role; locale: string; busy: string | null }) {
  const fresh = answer.rows.filter((row) => row.markedAt === null)
  const seen = answer.rows.filter((row) => row.markedAt !== null)
  const newShown = read(shownNew)
  const seenShown = read(shownSeen)
  const more = (left: number) => text(locale, 'showMore', { count: left })
  const capped = (left: number) => text(locale, 'notShown', { count: left })
  if (answer.rows.length === 0) {
    return answer.state === 'ready' ? <Empty icon="check" title={text(locale, 'noneTitle')} guidance={text(locale, role === 'sandbox' ? 'noneGuidanceSandbox' : 'noneGuidanceOther')} /> : null
  }
  return (
    <Stack gap={VIEW_GAP}>
      <Section title={text(locale, 'newGroup')} count={fresh.length} {...folding(folded, 'new')}>
        {fresh.length === 0 ? <NoticeLine tone="ok" text={text(locale, 'allSeen')} /> : fresh.slice(0, newShown).map((row) => <NewErrorRow key={row.signature} row={row} role={role} locale={locale} busy={busy} />)}
        <ShowMore shown={newShown} total={fresh.length} label={more} capped={capped} onPress={() => update(shownNew, (shown) => shown + PAGE_SIZE)} />
      </Section>
      {seen.length > 0 ? (
        <Section title={text(locale, 'seenGroup')} count={seen.length} {...folding(folded, 'seen')}>
          <PlainList label={text(locale, 'seenGroup')}>
            {seen.slice(0, seenShown).map((row) => (
              <SeenErrorRow key={row.signature} row={row} locale={locale} />
            ))}
          </PlainList>
          <ShowMore shown={seenShown} total={seen.length} label={more} capped={capped} onPress={() => update(shownSeen, (shown) => shown + PAGE_SIZE)} />
        </Section>
      ) : null}
    </Stack>
  )
}

// ---------------------------------------------------------------------------------------------
// The detail of one error

/**
 * One frame of the trace: its function, then its file and line as code. A frame of a script of the
 * workspace has actions to open the file at its line and *Add breakpoint here*, which tell it at a
 * glance; a frame of the platform, or of a script elsewhere, has neither. No mark leads it: a tone
 * with no word would say the same as the actions, by colour alone.
 */
function FrameRow({ frame, index, row, role, locale }: { frame: ErrorFrame; index: number; row: ErrorRow; role: Role; locale: string }) {
  const where = frame.line === null ? `${frame.file} · ${text(locale, 'frameNoLine')}` : `${frame.file}:${frame.line}`
  const name = frame.function ?? fileName(frame.file)
  const local = frame.openable
  const actions: IconAction[] = local
    ? [
        { icon: 'open-external', label: text(locale, 'openFile'), onPress: () => openFrame(role, row.signature, index) },
        { icon: 'flag', label: text(locale, 'addBreakpoint'), disabled: !frame.path || frame.line === null, onPress: () => addBreakpoint(locale, frame) }
      ]
    : []
  return (
    <RichRow
      title={name}
      subtitle={
        <Text size="sm" muted>
          <Code>{where}</Code>
        </Text>
      }
      actions={actions}
    />
  )
}

/** A moment of an error's detail, beside its label. */
function Moment({ label, at }: { label: string; at: number }) {
  return (
    <Control label={label} beside>
      <Text truncate>
        <RelativeTime at={at} />
      </Text>
    </Control>
  )
}

function ErrorDetail({ row, role, locale, busy }: { row: ErrorRow; role: Role; locale: string; busy: string | null }) {
  const isNew = row.markedAt === null
  const top = topOpenable(row)
  const fields: [ErrorsMessageKey, string | null][] = [
    ['pipeline', row.pipeline],
    ['logger', row.logger],
    ['level', row.level]
  ]
  const known = fields.filter((field): field is [ErrorsMessageKey, string] => field[1] !== null && field[1] !== '')
  const actions: IconAction[] = [
    isNew
      ? { icon: 'check', label: text(locale, 'mark'), disabled: busy !== null, onPress: () => mark(role, [row.signature], `mark:${row.signature}`) }
      : { icon: 'delete', label: text(locale, 'forget'), disabled: busy !== null, onPress: () => forget(role, row.signature) }
  ]
  if (top) actions.push({ icon: 'open-external', label: text(locale, 'openFile'), onPress: () => openFrame(role, row.signature, top.index) })
  if (top?.frame.path && top.frame.line !== null) actions.push({ icon: 'flag', label: text(locale, 'addBreakpoint'), onPress: () => addBreakpoint(locale, top.frame) })
  return (
    <Stack gap={VIEW_GAP}>
      <Row align="center" gap="xs">
        <IconButton icon="collapse" size="sm" variant="ghost" label={text(locale, 'back')} onPress={() => showError(null)} />
        <Box grow minWidth={0}>
          <ViewHeader title={text(locale, ROLE_KEYS[role])} actions={actions} />
        </Box>
      </Row>
      {/* A service entry with no pair found has no text: its logger is under *Where*, and no Message section is drawn. */}
      {row.message === '' ? null : (
        <Section title={text(locale, 'message')} {...folding(folded, 'message')}>
          <MaskedText text={row.message} />
        </Section>
      )}
      <Section title={text(locale, 'stateGroup')} {...folding(folded, 'state')}>
        <Control label={text(locale, 'stateLabel')} beside>
          <StateBadge tone={isNew ? 'attention' : 'off'}>{text(locale, isNew ? 'stateNew' : 'stateSeen')}</StateBadge>
        </Control>
        <Control label={text(locale, 'countLabel')} beside>
          <StateBadge tone={isNew ? 'attention' : 'off'}>{text(locale, 'times', { count: row.count })}</StateBadge>
        </Control>
        <Moment label={text(locale, 'lastSeen')} at={row.lastSeen} />
        <Moment label={text(locale, 'firstSeen')} at={row.firstSeen} />
        {row.markedAt === null ? null : <Moment label={text(locale, 'markedAt')} at={row.markedAt} />}
      </Section>
      {known.length > 0 ? (
        <Section title={text(locale, 'where')} {...folding(folded, 'where')}>
          {known.map(([key, value]) => (
            <Control key={key} label={text(locale, key)} beside>
              <MaskedText text={value} size="sm" />
            </Control>
          ))}
        </Section>
      ) : null}
      <Section title={text(locale, 'stack')} count={row.frames.length} {...folding(folded, 'stack')}>
        {row.frames.length === 0 ? (
          <Text size="sm" muted>
            {text(locale, 'noFrames')}
          </Text>
        ) : (
          row.frames.map((frame, index) => <FrameRow key={`frame-${index}`} frame={frame} index={index} row={row} role={role} locale={locale} />)
        )}
      </Section>
    </Stack>
  )
}

// ---------------------------------------------------------------------------------------------
// The view

function ErrorsView({ answer, failure, locale, busy }: { answer: RoleErrors | undefined; failure: string | undefined; locale: string; busy: string | null }) {
  const role = currentRole()
  const roleName = text(locale, ROLE_KEYS[role])
  const known = read(answers)
  const problem = read(openProblem)
  const note = read(breakpointNote)
  const reading = (answer?.reading ?? false) || busy === 'refresh'
  const fresh = answer?.rows.filter((row) => row.markedAt === null) ?? []
  const header = (
    <ViewHeader
      key="header"
      title={text(locale, 'title')}
      actions={fresh.length > 1 ? [{ icon: 'check', label: text(locale, 'markAll'), disabled: busy !== null, onPress: () => mark(role, fresh.map((row) => row.signature), 'mark-all') }] : []}
    />
  )
  const picker = (
    <Row key="role" align="center" gap="xs">
      <Box grow minWidth={0}>
        <Select
          label={text(locale, 'environment')}
          labelHidden
          value={role}
          options={ROLES.map((value) => {
            const name = text(locale, ROLE_KEYS[value])
            const count = known[value]?.rows.filter((row) => row.markedAt === null).length ?? 0
            return { value, label: count > 0 ? text(locale, 'roleOption', { role: name, count }) : name }
          })}
          onChange={pick}
        />
      </Box>
      {answer?.state === 'ready' ? (
        <Button size="sm" variant="solid" icon="refresh" disabled={reading || busy !== null} onPress={() => refresh(role)}>
          {reading ? text(locale, 'reading') : text(locale, 'readNow')}
        </Button>
      ) : null}
    </Row>
  )
  if (!answer) {
    return (
      <Stack gap={VIEW_GAP}>
        {header}
        {picker}
        <ErrorState title={text(locale, 'readFailedTitle')} message={wordError(locale, failure ?? 'action_failed')} retryLabel={text(locale, 'retry')} onRetry={() => load(role)} />
      </Stack>
    )
  }
  const detail = answer.rows.find((row) => row.signature === read(openError)) ?? null
  const blocks: OrcaNode[] = []
  if (failure) blocks.push(<ErrorState key="failure" title={text(locale, 'readFailedTitle')} message={wordError(locale, failure)} retryLabel={text(locale, 'retry')} onRetry={() => load(role)} busy={busy !== null} />)
  if (problem) blocks.push(<Notice key="open" tone="failed" title={text(locale, 'openFailedTitle')} detail={text(locale, openFailureKey(problem))} action={{ label: text(locale, 'dismiss'), icon: 'close', onPress: () => update(openProblem, () => null) }} />)
  if (note) blocks.push(<NoticeLine key="breakpoint" tone={note.ok ? 'ok' : 'failed'} text={note.text} action={{ label: text(locale, 'dismiss'), icon: 'close', onPress: () => update(breakpointNote, () => null) }} />)
  if (detail) {
    blocks.unshift(<ErrorDetail key={`detail-${detail.signature}`} row={detail} role={role} locale={locale} busy={busy} />)
    return <Stack gap={VIEW_GAP}>{blocks}</Stack>
  }
  blocks.unshift(header, picker, <ReadLine key="read" answer={answer} locale={locale} />)
  if (answer.state !== 'ready') {
    blocks.push(<NoticeLine key="not-ready" tone="attention" text={text(locale, 'notReady', { role: roleName })} action={{ label: text(locale, 'openSetup'), icon: 'settings', onPress: openSetup }} />)
  } else if (answer.error) {
    blocks.push(<ErrorState key="error" title={text(locale, 'readFailedTitle')} message={wordError(locale, answer.error)} retryLabel={text(locale, 'retry')} onRetry={() => refresh(role)} busy={busy !== null || answer.reading} />)
  }
  if (answer.missedSince !== null && answer.state === 'ready') blocks.push(<NoticeLine key="missed" tone="attention" text={text(locale, 'missed', { time: formatTime(answer.missedSince, locale) })} />)
  blocks.push(<ErrorsList key="list" answer={answer} role={role} locale={locale} busy={busy} />)
  return <Stack gap={VIEW_GAP}>{blocks}</Stack>
}

export const section: PanelSection = {
  id: 'errors',
  icon: 'bug',
  title: (locale) => t(messages, locale, 'title'),
  delivered: true,
  hasView: true,
  setup(ctx: PanelContext) {
    ctx.subscriptions.push(
      plugin.on('errors.changed', ({ role }) => {
        // The environment on screen is asked again; another one, when it is next picked.
        if (role === currentRole()) void load(role)
        else {
          delete lastJson[role]
          update(answers, (previous) => ({ ...previous, [role]: undefined }))
        }
      })
    )
    for (const role of ROLES) delete lastJson[role]
    void load(currentRole())
  },
  render(locale) {
    const role = currentRole()
    const answer = read(answers)[role]
    const failure = read(failures)[role]
    if (!answer && !failure) return null
    return <ErrorsView answer={answer} failure={failure} locale={locale ?? env.locale} busy={read(pending)} />
  },
  reset: resetErrorsView
}

/** Closes what is open in the view: an error's detail, the pages of rows drawn, its notes. */
export function resetErrorsView(): void {
  update(openError, () => null)
  update(shownNew, () => PAGE_SIZE)
  update(shownSeen, () => PAGE_SIZE)
  update(openProblem, () => null)
  update(breakpointNote, () => null)
}
