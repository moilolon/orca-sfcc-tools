// The engine piece's half of the panel, listed in src/panel/sections.ts: the Problems view. Under
// its header, how many problems of each severity the checkout has and when it was analysed; then a
// severity filter and a search; then the files with problems, a page at a time, each a row with its
// name, its path under it and its counts, then its first problems as rows (the message, its line;
// pressing one opens the file there). A file pressed opens its detail in place of the list, with a
// way back. The names that cannot be confirmed (phase 14) have a filter of their own with its
// count: never in *All*, the counts or the number of files, so a file whose only problems are of
// such names is listed under that filter alone.
//
// What it shows comes from the worker, masked: a file's path in the workspace and the names a
// problem's message is made of (an attribute, a template, a key). Never a host or a value of
// dw.json. The words are this piece's (`i18n.ts`), from each problem's code.
import { atom, Box, Button, env, IconButton, Input, read, RelativeTime, Row, Select, Skeleton, Stack, Text, update, type OrcaNode, type PanelContext } from 'orca'
import { plugin } from '../../panel/bridge'
import { t } from '../../core/i18n'
import type { PanelSection } from '../../core/piece'
import {
  Empty,
  ErrorState,
  folding,
  MAX_ROWS,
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
  type Pill,
  type StateTone
} from '../../panel/ui'
import { messages, openFailureKey, problemMessage, type EngineMessageKey } from './i18n'
import type { Problem, ProblemCounts, ProblemFile, ProblemSeverity, ProblemsList, ProblemsOfFile, Severity, SeverityFilter } from './protocol'

/** The severity shown, kept across runs of the plugin. */
const severityFilter = atom<string>('engineSeverity', 'all', { persist: 'plugin' })
/** The search typed. */
const searchText = atom<string>('engineSearch', '')
/** How many problems the list asks for: a page more with each *Show more*. */
const listLimit = atom<number>('engineLimit', PAGE_SIZE)
/** The file whose detail is open, by its path in the workspace; null for the list. */
const openFile = atom<string | null>('engineFile', null, { persist: 'plugin' })
/** How many of the open file's problems are drawn. */
const fileLimit = atom<number>('engineFileLimit', PAGE_SIZE)
/** The last answers, and the code of a request that failed (the next good answer clears it). */
const listAnswer = atom<ProblemsList | null>('engineList', null)
const fileAnswer = atom<ProblemsOfFile | null>('engineFileAnswer', null)
const failure = atom<string | null>('engineFailure', null)
/** Why the last file pressed did not open. */
const openProblem = atom<string | null>('engineOpenProblem', null)
/** The sections folded away, by name; kept, so a scenario can fold one. */
const folded: FoldedSections = atom<Readonly<Record<string, boolean>>>('engineFolded', {}, { persist: 'plugin' })

/** Each request gets a number: an answer to an older one, which can arrive late, is dropped. */
let asked = 0
let askedFile = 0
let lastJson = ''
let lastFileJson = ''

const TONE: Readonly<Record<ProblemSeverity, StateTone>> = { error: 'failed', warning: 'attention', info: 'off', unconfirmed: 'off' }

/** Each severity's word on a problem's row. */
const SEVERITY_WORD: Readonly<Record<ProblemSeverity, EngineMessageKey>> = { error: 'severityError', warning: 'severityWarning', info: 'severityInfo', unconfirmed: 'severityUnconfirmed' }

function text(locale: string, key: EngineMessageKey, vars?: Record<string, string | number>): string {
  return t(messages, locale, key, vars)
}

function codeOf(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'action_failed'
}

function currentSeverity(): SeverityFilter {
  const value = read(severityFilter)
  return value === 'error' || value === 'warning' || value === 'info' || value === 'unconfirmed' ? value : 'all'
}

/** The last part of a path: the name a person recognises. */
function fileName(path: string): string {
  return path.split('/').pop() || path
}

async function loadList(): Promise<void> {
  const mine = ++asked
  try {
    const answer = await plugin.request('engine.problems.list', { severity: currentSeverity(), search: read(searchText), limit: read(listLimit) })
    if (mine !== asked) return
    const json = JSON.stringify(answer)
    if (json !== lastJson) {
      lastJson = json
      update(listAnswer, () => answer)
    }
    if (read(failure) !== null) update(failure, () => null)
  } catch (error) {
    if (mine === asked) update(failure, () => codeOf(error))
  }
}

async function loadFile(): Promise<void> {
  const path = read(openFile)
  if (path === null) return
  const mine = ++askedFile
  try {
    const answer = await plugin.request('engine.problems.file', { path, severity: currentSeverity(), search: read(searchText), limit: read(fileLimit) })
    if (mine !== askedFile) return
    const json = JSON.stringify(answer)
    if (json !== lastFileJson) {
      lastFileJson = json
      update(fileAnswer, () => answer)
    }
  } catch (error) {
    if (mine === askedFile) update(failure, () => codeOf(error))
  }
}

/**
 * Asks again after the worker said the problems changed. Posts that come while an answer is awaited
 * make one more request once it came, never one each: however fast the worker posts, the view asks
 * at most one list and one file at a time, and draws at most once per answer.
 */
let reloading: Promise<void> | null = null
let reloadAgain = false
function reloadOnChange(): void {
  if (reloading) {
    reloadAgain = true
    return
  }
  reloading = Promise.all([loadList(), loadFile()]).then(() => {
    reloading = null
    if (reloadAgain) {
      reloadAgain = false
      reloadOnChange()
    }
  })
}

/** Asks at once, for what the person changed (a filter, a search): its answer is the one that counts. */
function reload(): void {
  void loadList()
  void loadFile()
}

function pickSeverity(value: string): void {
  update(severityFilter, () => value)
  update(listLimit, () => PAGE_SIZE)
  update(fileLimit, () => PAGE_SIZE)
  reload()
}

function search(value: string): void {
  update(searchText, () => value)
  update(listLimit, () => PAGE_SIZE)
  update(fileLimit, () => PAGE_SIZE)
  reload()
}

function showFile(path: string | null): void {
  update(openFile, () => path)
  update(fileLimit, () => PAGE_SIZE)
  update(fileAnswer, () => null)
  update(openProblem, () => null)
  lastFileJson = ''
  void loadFile()
}

async function retry(): Promise<void> {
  try {
    const answer = await plugin.request('engine.problems.refresh', {})
    lastJson = JSON.stringify(answer)
    update(listAnswer, () => answer)
    update(failure, () => null)
  } catch (error) {
    update(failure, () => codeOf(error))
  }
}

async function openAt(path: string, problem: Problem): Promise<void> {
  update(openProblem, () => null)
  try {
    const result = await plugin.request('engine.problems.open', { path, line: problem.line, column: problem.column })
    if (!result.opened) update(openProblem, () => result.reason ?? 'action_failed')
  } catch (error) {
    update(openProblem, () => codeOf(error))
  }
}

function total(counts: ProblemCounts): number {
  return counts.error + counts.warning + counts.info
}

// ---------------------------------------------------------------------------------------------
// Blocks

/** One pill per severity that has problems, each saying how many. */
function countPills(counts: ProblemCounts, locale: string): Pill[] {
  const pills: Pill[] = []
  const add = (severity: Severity, one: EngineMessageKey, many: EngineMessageKey) => {
    const count = counts[severity]
    if (count > 0) pills.push({ label: count === 1 ? text(locale, one) : text(locale, many, { count }), tone: TONE[severity] })
  }
  add('error', 'countErrorOne', 'countError')
  add('warning', 'countWarningOne', 'countWarning')
  add('info', 'countInfoOne', 'countInfo')
  return pills
}

/** The checkout's counts, one badge per severity that has problems. */
function CountBadges({ counts, locale }: { counts: ProblemCounts; locale: string }) {
  return (
    <Row gap="xs" wrap>
      {countPills(counts, locale).map((pill) => (
        <StateBadge key={pill.label} tone={pill.tone}>
          {pill.label}
        </StateBadge>
      ))}
    </Row>
  )
}

/** Where a problem is: its line, and the storefronts it is missing on or how many cartridges a name not confirmed may be in. */
function whereOf(problem: Problem, locale: string): string {
  if (problem.severity === 'unconfirmed') {
    const count = Number(problem.args.cartridges ?? '1')
    return count === 1 ? text(locale, 'lineUnconfirmedOne', { line: problem.line }) : text(locale, 'lineUnconfirmed', { line: problem.line, count })
  }
  return problem.args.storefronts ? text(locale, 'lineOn', { line: problem.line, storefronts: problem.args.storefronts }) : text(locale, 'line', { line: problem.line })
}

/** One problem: its message (wrapping), its line, its severity; pressing it opens the file there. */
function ProblemRow({ path, problem, locale }: { path: string; problem: Problem; locale: string }) {
  return <PlainRow title={problemMessage(locale, problem)} description={whereOf(problem, locale)} pills={[{ label: text(locale, SEVERITY_WORD[problem.severity]), tone: TONE[problem.severity] }]} onPress={() => void openAt(path, problem)} />
}

/** A file's pills: one per counted severity it has, and under their own filter its names not confirmed. */
function filePills(file: ProblemFile, locale: string): Pill[] {
  const pills = countPills(file.counts, locale)
  if (currentSeverity() === 'unconfirmed' && file.unconfirmed > 0) {
    pills.push({ label: file.unconfirmed === 1 ? text(locale, 'countUnconfirmedOne') : text(locale, 'countUnconfirmed', { count: file.unconfirmed }), tone: TONE.unconfirmed })
  }
  return pills
}

/** A file of the list: its name (pressing it opens its detail), its path under it, its counts; then its first problems. */
function FileBlock({ file, locale }: { file: ProblemFile; locale: string }) {
  return (
    <Stack gap="xs">
      <RichRow title={fileName(file.path)} subtitle={file.path} pills={filePills(file, locale)} onPress={() => showFile(file.path)} />
      <PlainList label={fileName(file.path)}>
        {file.problems.map((problem, index) => (
          <ProblemRow key={`${problem.start}-${problem.code}-${index}`} path={file.path} problem={problem} locale={locale} />
        ))}
      </PlainList>
      {file.more > 0 ? (
        <Row>
          <Button size="xs" variant="ghost" icon="next" onPress={() => showFile(file.path)}>
            {text(locale, 'moreInFile', { count: file.more })}
          </Button>
        </Row>
      ) : null}
    </Stack>
  )
}

/**
 * The severity filter, with each severity's count, and the search. The names not confirmed have an
 * option of their own, offered while there are some (or it is the one chosen), never counted in *All*.
 */
function Filters({ answer, locale }: { answer: ProblemsList; locale: string }) {
  const { counts } = answer
  const unconfirmed = answer.unconfirmed.problems > 0 || currentSeverity() === 'unconfirmed' ? [{ value: 'unconfirmed', label: text(locale, 'filterUnconfirmed', { count: answer.unconfirmed.problems }) }] : []
  return (
    <Stack gap="xs">
      <Select
        label={text(locale, 'filterLabel')}
        labelHidden
        value={currentSeverity()}
        options={[
          { value: 'all', label: text(locale, 'filterAll', { count: total(counts) }) },
          { value: 'error', label: text(locale, 'filterError', { count: counts.error }) },
          { value: 'warning', label: text(locale, 'filterWarning', { count: counts.warning }) },
          { value: 'info', label: text(locale, 'filterInfo', { count: counts.info }) },
          ...unconfirmed
        ]}
        onChange={pickSeverity}
      />
      <Input label={text(locale, 'searchLabel')} labelHidden type="search" placeholder={text(locale, 'searchPlaceholder')} value={read(searchText)} maxLength={200} onChange={search} />
    </Stack>
  )
}

/** When the checkout was analysed, or that it is being analysed again, in one muted line. */
function AnalysedLine({ answer, locale }: { answer: ProblemsList; locale: string }) {
  if (answer.busy) return <NoticeLine tone="busy" text={text(locale, 'analysingAgain')} />
  if (answer.analysedAt === null) return null
  return (
    <Text size="sm" muted>
      {text(locale, 'analysedAt')} <RelativeTime at={answer.analysedAt} format="short" />
    </Text>
  )
}

function OpenNotice({ locale }: { locale: string }) {
  const problem = read(openProblem)
  if (!problem) return null
  return <Notice tone="failed" title={text(locale, 'openFailedTitle')} detail={text(locale, openFailureKey(problem))} action={{ label: text(locale, 'dismiss'), icon: 'close', onPress: () => update(openProblem, () => null) }} />
}

// ---------------------------------------------------------------------------------------------
// The view

/** A file's detail in place of the list: a way back, its name and path, every problem of it that matches. */
function FileDetail({ path, locale }: { path: string; locale: string }) {
  const answer = read(fileAnswer)
  const header = (
    <Row key="back" align="center" gap="xs">
      <IconButton icon="collapse" size="sm" variant="ghost" label={text(locale, 'back')} onPress={() => showFile(null)} />
      <Box grow minWidth={0}>
        <ViewHeader title={fileName(path)} subtitle={path} />
      </Box>
    </Row>
  )
  if (!answer || answer.path !== path) return <Stack gap={VIEW_GAP}>{[header, <Skeleton key="loading" lines={3} label={text(locale, 'fileProblems')} />]}</Stack>
  const blocks: OrcaNode[] = [header, <OpenNotice key="open" locale={locale} />]
  if (answer.total === 0) {
    const filtered = Boolean(read(searchText)) || currentSeverity() !== 'all'
    blocks.push(<Empty key="clean" icon="check" title={text(locale, filtered ? 'noMatchTitle' : 'cleanTitle')} guidance={text(locale, filtered ? 'noMatchGuidance' : 'cleanGuidance')} />)
    return <Stack gap={VIEW_GAP}>{blocks}</Stack>
  }
  blocks.push(
    <Section key="problems" title={text(locale, 'fileProblems')} count={answer.total} {...folding(folded, 'file')}>
      <PlainList label={text(locale, 'fileProblems')}>
        {answer.problems.map((problem, index) => (
          <ProblemRow key={`${problem.start}-${problem.code}-${index}`} path={answer.path} problem={problem} locale={locale} />
        ))}
      </PlainList>
      <ShowMore
        shown={answer.problems.length}
        total={answer.total}
        label={(left) => text(locale, 'showMore', { count: left })}
        capped={(left) => text(locale, 'notShown', { count: left })}
        onPress={() => {
          update(fileLimit, (limit) => Math.min(MAX_ROWS, limit + PAGE_SIZE))
          void loadFile()
        }}
      />
    </Section>
  )
  return <Stack gap={VIEW_GAP}>{blocks}</Stack>
}

/**
 * Why names may go unchecked: storefront paths that name cartridges the checkout does not hold,
 * along which no name is told missing: one the checkout has nowhere is listed as not confirmed
 * (phase 14), under its own filter. A fact of the checkout, never a problem: in no count, with no
 * button (nothing here changes it); the empty state under it says only that nothing else was found,
 * so the two never contradict each other.
 */
function UncheckedNotice({ answer, locale }: { answer: ProblemsList; locale: string }) {
  return <Notice tone="off" title={text(locale, 'uncheckedTitle')} detail={text(locale, 'uncheckedDetail', { count: answer.unchecked.affected, total: answer.unchecked.storefronts })} />
}

function ProblemsView({ answer, locale }: { answer: ProblemsList; locale: string }) {
  const header = <ViewHeader key="header" title={text(locale, 'title')} />
  if (answer.state === 'none') return <Empty icon="search" title={text(locale, 'noneTitle')} guidance={text(locale, 'noneGuidance')} />
  if (answer.state === 'failed') {
    const reason = answer.error === 'index_failed' ? 'index_failed' : 'analysis_failed'
    return (
      <Stack gap={VIEW_GAP}>
        {header}
        <ErrorState title={text(locale, 'failedTitle')} message={text(locale, reason)} retryLabel={text(locale, 'retry')} onRetry={retry} />
      </Stack>
    )
  }
  if (answer.state === 'indexing' || answer.state === 'analysing') {
    return (
      <Stack gap={VIEW_GAP}>
        {header}
        <NoticeLine tone="busy" text={text(locale, answer.state === 'indexing' ? 'stateIndexing' : 'stateAnalysing')} />
        <Skeleton lines={4} label={text(locale, answer.state === 'indexing' ? 'stateIndexing' : 'stateAnalysing')} />
      </Stack>
    )
  }
  const open = read(openFile)
  if (open !== null) return <FileDetail path={open} locale={locale} />
  const unchecked = answer.unchecked.affected > 0
  const blocks: OrcaNode[] = [
    header,
    <Stack key="summary" gap="xs">
      <CountBadges counts={answer.counts} locale={locale} />
      <AnalysedLine answer={answer} locale={locale} />
    </Stack>
  ]
  if (unchecked) blocks.push(<UncheckedNotice key="unchecked" answer={answer} locale={locale} />)
  if (total(answer.counts) === 0 && answer.unconfirmed.problems === 0) {
    blocks.push(<Empty key="clean" icon="check" title={text(locale, unchecked ? 'nothingElseTitle' : 'cleanTitle')} guidance={text(locale, 'cleanGuidance')} />)
    return <Stack gap={VIEW_GAP}>{blocks}</Stack>
  }
  blocks.push(<Filters key="filters" answer={answer} locale={locale} />, <OpenNotice key="open" locale={locale} />)
  if (answer.matching.problems === 0) {
    // Only names not confirmed, and *All* chosen: nothing else was found, and they are under their filter.
    const onlyUnconfirmed = total(answer.counts) === 0 && currentSeverity() === 'all' && !read(searchText)
    blocks.push(
      onlyUnconfirmed ? (
        <Empty key="none" icon="check" title={text(locale, 'nothingElseTitle')} guidance={text(locale, 'unconfirmedGuidance')} />
      ) : (
        <Empty key="none" icon="filter" title={text(locale, 'noMatchTitle')} guidance={text(locale, 'noMatchGuidance')} />
      )
    )
    return <Stack gap={VIEW_GAP}>{blocks}</Stack>
  }
  const listed = answer.page.reduce((sum, file) => sum + file.problems.length, 0)
  blocks.push(
    <Section key="files" title={text(locale, 'files')} count={answer.matching.files} {...folding(folded, 'files')}>
      {answer.page.map((file) => (
        <FileBlock key={file.path} file={file} locale={locale} />
      ))}
      <ShowMore
        shown={listed}
        total={answer.matching.listable}
        label={(left) => text(locale, 'showMore', { count: left })}
        capped={(left) => text(locale, 'notShown', { count: left })}
        onPress={() => {
          update(listLimit, (limit) => Math.min(MAX_ROWS, limit + PAGE_SIZE))
          void loadList()
        }}
      />
    </Section>
  )
  return <Stack gap={VIEW_GAP}>{blocks}</Stack>
}

export const section: PanelSection = {
  id: 'engine',
  icon: 'search',
  title: (locale) => t(messages, locale, 'title'),
  delivered: true,
  hasView: true,
  setup(ctx: PanelContext) {
    ctx.subscriptions.push(plugin.on('engine.problems.changed', () => reloadOnChange()))
    lastJson = ''
    lastFileJson = ''
    reloading = null
    reloadAgain = false
    reload()
  },
  render(locale) {
    const answer = read(listAnswer)
    const failed = read(failure)
    const words = locale ?? env.locale
    if (!answer) {
      if (!failed) return null
      return <ErrorState title={text(words, 'failedTitle')} message={text(words, 'analysis_failed')} retryLabel={text(words, 'retry')} onRetry={() => loadList()} />
    }
    return <ProblemsView answer={answer} locale={words} />
  },
  reset: resetEngineView
}

/** Closes what is open in the view: a file's detail, the pages drawn, the search, its note. */
export function resetEngineView(): void {
  update(openFile, () => null)
  update(listLimit, () => PAGE_SIZE)
  update(fileLimit, () => PAGE_SIZE)
  update(searchText, () => '')
  update(openProblem, () => null)
  reload()
}
