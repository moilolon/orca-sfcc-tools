// The building blocks of the panel: what every view is made of, so the sections the pieces write
// look like one panel. Each block is built only from Orca's own components and holds no text of
// its own: the caller words everything in Orca's language. CLAUDE.md, "Panel look", says which
// block goes where.
//
// Two generations live here until phase 12.2 has moved every piece's view: the blocks in Orca's
// style (`ViewHeader`, `RichRow`, `PlainRow`, `Section`, `Control`), which the shell and the setup
// view use, and the old ones they replace (`Group`, `LabelledRow`, `ListRow`), which only the
// pieces' views still use and which go with 12.2. The rest is shared by both.
import { Badge, Box, Button, Callout, Code, Collapsible, EmptyState, IconButton, Input, Link, List, ListItem, read, Row, Spinner, Stack, Text, update, type Atom, type Gap, type IconName, type OrcaNode, type Tone } from 'orca'

/**
 * The plugin's tones, by what they mean rather than by colour: `ok` done or ready, `busy` working
 * now, `attention` usable but something is missing, `failed` broken or refused, `off` not set up
 * or not running.
 */
export type StateTone = 'ok' | 'busy' | 'attention' | 'failed' | 'off'

/** The Orca tone each of the plugin's tones is drawn with. */
export const TONES: Readonly<Record<StateTone, Tone>> = {
  ok: 'success',
  busy: 'accent',
  attention: 'warning',
  failed: 'danger',
  off: 'neutral'
}

/** The icon a notice of each tone leads with, so its tone is never told by colour alone. */
export const NOTICE_ICONS: Readonly<Record<StateTone, IconName>> = {
  ok: 'check',
  busy: 'info',
  attention: 'warning',
  failed: 'error',
  off: 'info'
}

/** The one button of a notice: what fixes the problem, or leads to where it is fixed. */
export type NoticeAction = { label: string; onPress: () => unknown; icon?: IconName; disabled?: boolean }

/** A state in one or two words (`Ready`, `Not started`), coloured by its tone. */
export function StateBadge({ tone, children }: { tone: StateTone; children: string }) {
  return <Badge tone={TONES[tone]}>{children}</Badge>
}

/** The width every mark takes, so the names beside a dot, a spinner and the `ok` badge line up. */
export const MARK_WIDTH = 24

/**
 * A small round mark in a tone: a spinner while `busy`, a hollow ring for `off`, a dot for the
 * other states. It sits beside a text that says the same; `label` names a spinner for screen
 * readers. `ok` is Orca's own success badge with no words, a solid green dot in a small outline:
 * Orca draws a Box's `success` background and border as faint tints (10% and 25%), so a Box dot
 * read grey beside words that said ready, and no other component of Orca's draws a solid green
 * (no icon takes the success tone). `attention` and `failed` keep their Box, whose border Orca
 * draws solid.
 */
export function StateMark({ tone, label = '' }: { tone: StateTone; label?: string }) {
  return (
    <Box width={MARK_WIDTH} align="center" justify="center" shrink={false}>
      {tone === 'busy' ? (
        <Spinner label={label} labelHidden />
      ) : tone === 'ok' ? (
        <Badge tone={TONES.ok} />
      ) : tone === 'off' ? (
        <Box width={10} height={10} radius="full" border={true} />
      ) : (
        <Box width={10} height={10} radius="full" border={TONES[tone]} background={TONES[tone]} />
      )}
    </Box>
  )
}

/**
 * A label on the left and its value on the right: a text (cut with an ellipsis when it does not
 * fit), a `StateBadge` or a small control. Old block, replaced by `Control` and removed with 12.2.
 */
export function LabelledRow({ label, children }: { label: string; children?: OrcaNode }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Text muted truncate>
        {label}
      </Text>
      {typeof children === 'string' || typeof children === 'number' ? <Text truncate>{String(children)}</Text> : children}
    </Row>
  )
}

/**
 * A titled part of a view. Never a card: a view is a list of groups, one under the other. Old
 * block, replaced by `Section` and removed with 12.2.
 */
export function Group({ title, action, children }: { title: string; action?: OrcaNode; children?: OrcaNode }) {
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Text size="sm" weight="semibold" muted>
          {title}
        </Text>
        {action ?? null}
      </Row>
      <Stack gap="xs">{children}</Stack>
    </Stack>
  )
}

/** The buttons of a view or a group, side by side, wrapping onto a new line when narrow. */
export function Actions({ children }: { children?: OrcaNode }) {
  return (
    <Row gap="sm" wrap>
      {children}
    </Row>
  )
}

/** Nothing to show yet, and one line on what brings something. */
export function Empty({ title, guidance, icon }: { title: string; guidance: string; icon?: IconName }) {
  return <EmptyState title={title} description={guidance} icon={icon} />
}

/**
 * The longest a notice's line may be: two lines of a 300 px sidebar. A test holds every text a
 * notice can show to it, in both languages.
 */
export const NOTICE_MAX_CHARS = 76

/**
 * A problem a view must show and the status line does not: an icon, a title of a few words
 * (`Sandbox not set up`), at most one short line on why (it wraps, never cut: at 300 px it may
 * take two), and one button that fixes it or leads to where it is fixed (`Open setup`, `Retry`),
 * beside the line when it fits and under it when not. Never a paragraph.
 */
export function Notice({ tone, title, detail, action }: { tone: StateTone; title: string; detail?: string; action?: NoticeAction }) {
  return (
    <Callout tone={TONES[tone]} icon={NOTICE_ICONS[tone]} title={title}>
      {detail || action ? (
        <Row align="center" justify="between" gap="sm" wrap>
          {detail ? (
            <Text size="sm">{detail}</Text>
          ) : (
            <Box grow />
          )}
          {action ? (
            <Button size="xs" variant="outline" icon={action.icon} disabled={action.disabled ?? false} onPress={action.onPress}>
              {action.label}
            </Button>
          ) : null}
        </Row>
      ) : null}
    </Callout>
  )
}

/**
 * A problem the status line already says, or a passing fact: one line with a state mark (it wraps,
 * never cut) and, at most, one small button, beside it when it fits and under it when not. Never
 * a callout.
 */
export function NoticeLine({ tone, text, action }: { tone: StateTone; text: string; action?: NoticeAction }) {
  return (
    <Row align="center" justify="between" gap="xs" wrap>
      <Row align="center" gap="sm">
        <StateMark tone={tone} label={text} />
        <Text size="sm" muted>
          {text}
        </Text>
      </Row>
      {action ? (
        <Button size="xs" variant="ghost" icon={action.icon} disabled={action.disabled ?? false} onPress={action.onPress}>
          {action.label}
        </Button>
      ) : null}
    </Row>
  )
}

/**
 * A value typed in a field and kept only when asked: on Enter, or with the small button beside it
 * (enabled once what is typed differs from the value kept). Orca's field reports every key and has
 * no blur, so nothing is kept while typing. Its label, the field and the button take one line;
 * when they do not fit (a narrow panel, a long label), the field and its button go under the label
 * together, never apart (`FIELD_MIN_WIDTH`). `error` is said under them, in the failed colour.
 *
 * The label stands in a column of its own (`labelColumn`, `labelColumnWidth`): the controls of one
 * section are given one width, that of their longest label in the language drawn, so their inputs
 * start at one place and end at one right edge; a field alone takes its own label's width. The
 * line is `fieldLine`'s, which a `Control` with a `column` draws too.
 */
export function TextField({
  label,
  value,
  error,
  maxLength,
  disabled = false,
  dirty,
  saveLabel,
  labelColumn,
  onChange,
  onSave
}: {
  label: string
  value: string
  error?: string
  maxLength?: number
  disabled?: boolean
  dirty: boolean
  /** The width of the label's column, shared by the fields of a group; its own label's when left out. */
  labelColumn?: number
  saveLabel: string
  onChange: (value: string) => void
  onSave: (value: string) => void
}) {
  const line = fieldLine(
    label,
    labelColumn ?? labelColumnWidth([label]),
    <>
      <Box grow minWidth={0}>
        <Input label={label} labelHidden value={value} maxLength={maxLength} invalid={!!error} disabled={disabled} onChange={onChange} onSubmit={onSave} />
      </Box>
      <Button size="xs" variant="outline" disabled={disabled || !dirty} onPress={() => onSave(value)}>
        {saveLabel}
      </Button>
    </>
  )
  if (!error) return line
  return (
    <Stack gap={CONTROL_GAP}>
      {line}
      {controlError(error)}
    </Stack>
  )
}

/**
 * Something failed: what, in the title; why, in one line (worded with `wordError`); and, when
 * trying again can help, a button for it. A `Notice` in the failed tone.
 */
export function ErrorState({
  title,
  message,
  retryLabel,
  onRetry,
  busy = false
}: {
  title: string
  message: string
  retryLabel?: string
  onRetry?: () => unknown
  busy?: boolean
}) {
  return <Notice tone="failed" title={title} detail={message} action={onRetry && retryLabel ? { label: retryLabel, onPress: onRetry, icon: 'refresh', disabled: busy } : undefined} />
}

/**
 * One item of a list: a state mark, its name (cut when it does not fit), an optional second line
 * (`detail`: a branch, a code version; a text is drawn muted and cut, anything else as given, such
 * as a `Text` holding a `RelativeTime` or a `Code` path), a short note on the right (`uploading…`,
 * `3 new`) and, after it, the item's own small buttons (`actions`, `IconButton`s with a label).
 * `current` sets the name in a heavier weight. With `onPress` the name is a link that opens the
 * item (the log entry, the file at its line). Old block, replaced by `RichRow` and `PlainRow` and
 * removed with 12.2.
 */
export function ListRow({
  tone,
  title,
  detail,
  note,
  noteTone,
  current = false,
  onPress,
  actions
}: {
  tone: StateTone
  title: string
  detail?: OrcaNode
  note?: string
  noteTone?: StateTone
  current?: boolean
  onPress?: () => unknown
  actions?: OrcaNode
}) {
  const name = (
    <Text truncate weight={current ? 'semibold' : 'regular'}>
      {onPress ? <Link onPress={onPress}>{title}</Link> : title}
    </Text>
  )
  return (
    <Row justify="between" align="center" gap="sm">
      <Row align="center" gap="sm">
        <StateMark tone={tone} label={note ?? title} />
        {detail ? (
          <Stack gap="none">
            {name}
            {typeof detail === 'string' ? (
              <Text size="sm" muted truncate>
                {detail}
              </Text>
            ) : (
              detail
            )}
          </Stack>
        ) : (
          name
        )}
      </Row>
      {note || actions ? (
        <Row align="center" gap="xs">
          {note ? (
            noteTone && noteTone !== 'off' ? (
              <Text size="sm" tone={TONES[noteTone]}>
                {note}
              </Text>
            ) : (
              <Text size="sm" muted>
                {note}
              </Text>
            )
          ) : null}
          {actions ?? null}
        </Row>
      ) : null}
    </Row>
  )
}

/**
 * What a masked or normalised text put in place of a value: `#` for a number, `<code>`,
 * `<host>`, `<locale>` and the like, `***` for a value of dw.json.
 */
const PLACEHOLDER = /(<[a-z][a-z-]*>|\*\*\*|#(?:[.,:]#)*)/g

/** A masked text cut into its words and its placeholders, in order. */
export function placeholderParts(text: string): { text: string; placeholder: boolean }[] {
  const parts: { text: string; placeholder: boolean }[] = []
  let last = 0
  for (const match of text.matchAll(PLACEHOLDER)) {
    const at = match.index ?? 0
    if (at > last) parts.push({ text: text.slice(last, at), placeholder: false })
    parts.push({ text: match[0], placeholder: true })
    last = at + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last), placeholder: false })
  return parts
}

/**
 * A masked text, wrapping, with what masking or normalising put in place of a value drawn as code,
 * so a `#` or a `<host>` reads as a stand-in, not as part of the message.
 */
export function MaskedText({ text, size }: { text: string; size?: 'sm' | 'md' }) {
  return <Text size={size}>{placeholderParts(text).map((part, index) => (part.placeholder ? <Code key={`p${index}`}>{part.text}</Code> : part.text))}</Text>
}

/** How many rows a long list draws at first, and how many more each *Show more* adds. */
export const PAGE_SIZE = 25

/**
 * The most rows a list ever draws, however often *Show more* is pressed: past it, a view narrows
 * the list instead (a search, a filter). It keeps a view well under its size budget.
 */
export const MAX_ROWS = 100

/**
 * The end of a long list drawn a page at a time: a small button that draws more, saying how many
 * are left; at `MAX_ROWS`, one muted line saying how many are not drawn (`capped`). Nothing when
 * every row is drawn.
 */
export function ShowMore({
  shown,
  total,
  label,
  capped,
  onPress
}: {
  shown: number
  total: number
  label: (left: number) => string
  capped: (left: number) => string
  onPress: () => unknown
}) {
  if (shown >= total) return null
  if (shown >= MAX_ROWS) {
    return (
      <Text size="sm" muted>
        {capped(total - shown)}
      </Text>
    )
  }
  return (
    <Row>
      <Button size="xs" variant="ghost" icon="expand" onPress={onPress}>
        {label(total - shown)}
      </Button>
    </Row>
  )
}

// ---------------------------------------------------------------------------------------------
// The blocks in Orca's style (phase 12): drawn after Orca's own tabs (sessions, files, source
// control) as far as a components panel can (spike S11: no header component, no segmented control,
// a `Collapsible` whose title is a string with no room for actions, no icon on its own).

/**
 * An action drawn as an icon: a header's, a rich row's. Always with a label, which Orca uses as its
 * accessible name and its tooltip.
 */
export type IconAction = { icon: IconName; label: string; onPress: () => unknown; disabled?: boolean }

function iconActions(actions: readonly IconAction[], size: 'xs' | 'sm'): OrcaNode {
  return actions.map((action) => (
    <IconButton key={`${action.icon}-${action.label}`} icon={action.icon} size={size} variant="ghost" label={action.label} disabled={action.disabled ?? false} onPress={action.onPress} />
  ))
}

/**
 * The head of a view: its title, a muted subtitle under it (what the view is about: a workspace, a
 * session), both cut when they do not fit, and the view's actions as icons on the right. A
 * section's actions go here too: a folded section has no room for them (S11).
 */
export function ViewHeader({ title, subtitle, actions = [] }: { title: string; subtitle?: string; actions?: readonly IconAction[] }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Box grow minWidth={0}>
        <Text weight="semibold" truncate>
          {title}
        </Text>
        {subtitle ? (
          <Text size="sm" muted truncate>
            {subtitle}
          </Text>
        ) : null}
      </Box>
      {actions.length > 0 ? (
        <Row align="center" gap="xs">
          {iconActions(actions, 'sm')}
        </Row>
      ) : null}
    </Row>
  )
}

/** A pill of a row: a state or a fact in one or two words, coloured by its tone. */
export type Pill = { label: string; tone: StateTone }

function pillsOf(pills: readonly Pill[]): OrcaNode {
  return pills.map((pill, index) => (
    <Badge key={`pill-${index}`} tone={TONES[pill.tone]}>
      {pill.label}
    </Badge>
  ))
}

/**
 * What leads a `RichRow`: a state mark (its tone, and the words it stands for), or an icon of its
 * own (a piece's, as its button in the bar has it) as an icon button named `label`, which runs
 * `onPress` and is drawn disabled without it, so no button that does nothing is ever drawn.
 */
export type RowLead = { tone: StateTone; label?: string } | { icon: IconName; label: string; onPress?: () => unknown }

/**
 * An item of a list with its state on its own line (a workspace, a new error, an environment): a
 * lead (`lead`: a state mark, an icon of its own, or nothing when its pills say the state), its title
 * (a link when `onPress` opens the item), its pills on the same line at its
 * right, a muted subtitle under them (a path, a branch, why it is not ready; a text is cut,
 * anything else drawn as given, such as a `Text` holding a `RelativeTime`), and its own actions as
 * icons on the right. The title is never cut: a long one wraps, and when the title and its pills do
 * not fit one line the pills go under it, together. A path is the subtitle with the file's name as
 * the title, so a name is never cut in two. It costs up to `RICH_ROW_NODES` nodes, never past
 * `RICH_ROW_MAX_NODES`: a view draws at most one list of them that can grow (paged to `MAX_ROWS`),
 * every other such list `PlainRow`s; a short fixed list (the setup view's environments and pieces)
 * may be rich rows too.
 */
export function RichRow({
  lead,
  title,
  subtitle,
  pills = [],
  actions = [],
  current = false,
  onPress
}: {
  lead?: RowLead
  title: string
  subtitle?: OrcaNode
  pills?: readonly Pill[]
  actions?: readonly IconAction[]
  current?: boolean
  onPress?: () => unknown
}) {
  const sub = subtitle === undefined || subtitle === null || subtitle === '' ? null : typeof subtitle === 'string' ? (
    <Text size="sm" muted truncate>
      {subtitle}
    </Text>
  ) : (
    subtitle
  )
  // One pill sits on the title's line as it is; two are held together, so they wrap as one.
  const trailing = pills.length === 0 ? null : pills.length === 1 ? pillsOf(pills) : (
    <Row align="center" gap="xs">
      {pillsOf(pills)}
    </Row>
  )
  return (
    <Row align="center" gap="sm">
      {lead === undefined ? null : 'tone' in lead ? (
        <StateMark tone={lead.tone} label={lead.label ?? title} />
      ) : (
        <IconButton icon={lead.icon} size="xs" variant="ghost" label={lead.label} disabled={!lead.onPress} onPress={lead.onPress} />
      )}
      <Box grow minWidth={0}>
        <Row justify="between" align="center" gap="xs" wrap>
          <Text weight={current ? 'semibold' : 'regular'}>{onPress ? <Link onPress={onPress}>{title}</Link> : title}</Text>
          {trailing}
        </Row>
        {sub}
      </Box>
      {iconActions(actions, 'xs')}
    </Row>
  )
}

/**
 * The most nodes a `RichRow` costs: its mark, a link title on a line of its own with two pills
 * held together, a subtitle and two actions. S11 measured 16 with the pills under the title; the
 * line that holds the title and its pills is one more. A test holds the block to it.
 */
export const RICH_ROW_NODES = 17

/**
 * The most nodes a `RichRow` may ever cost, the ceiling a change of the block is held to: one list
 * of `MAX_ROWS` rows at it, a full list of `PlainRow`s and a short fixed list of ten rich rows (the
 * setup view's environments and pieces) fit `VIEW_BUDGET` (about 3,900 nodes of 4,500), and a
 * second growing list of rich rows at it would not.
 */
export const RICH_ROW_MAX_NODES = 30

/**
 * An item of a list that is read more than acted on (a seen error, a breakpoint): Orca's own list
 * item, an icon, its title, a muted description and its pills under them. Orca draws a list item's
 * children under its title and has no place beside it, so a row whose state belongs on its own line
 * is a `RichRow`. With `onPress` the whole row opens the item, so it holds no other control. It
 * costs up to `PLAIN_ROW_NODES` nodes with two pills.
 */
export function PlainRow({
  title,
  description,
  icon,
  pills = [],
  current = false,
  disabled = false,
  onPress
}: {
  title: string
  description?: string
  icon?: IconName
  pills?: readonly Pill[]
  current?: boolean
  disabled?: boolean
  onPress?: () => unknown
}) {
  return (
    <ListItem title={title} description={description || undefined} icon={icon} current={current} disabled={disabled} onPress={onPress}>
      {pills.length > 0 ? (
        <Row align="center" gap="xs" wrap>
          {pillsOf(pills)}
        </Row>
      ) : null}
    </ListItem>
  )
}

/**
 * The list `PlainRow`s go in: Orca draws a list item only as a direct child of a list, and refuses
 * the panel otherwise. `label` names the list for screen readers (the section's title).
 */
export function PlainList({ label, children }: { label: string; children?: OrcaNode }) {
  return <List label={label}>{children}</List>
}

/** The most nodes a `PlainRow` with two pills costs (S11). A test holds the block to it. */
export const PLAIN_ROW_NODES = 6

/**
 * A section's title with its count written in it, as Orca's folded sections show it: `Workspaces
 * (3)`. Orca's `Collapsible` takes a string title, so the count cannot be a badge.
 */
export function sectionTitle(title: string, count?: number): string {
  return count === undefined ? title : `${title} (${count})`
}

/**
 * A part of a view that folds: its title (with its count, when it is a list) and what it holds,
 * one row under the other. What it holds stands apart from its title (`SECTION_PADDING` above and
 * below it) and its rows `SECTION_GAP` apart, more than a control's label is from its control
 * (`CONTROL_GAP`) and less than the view puts between two sections (`VIEW_GAP`): the rhythm that
 * tells a section from its content and a label from the control before it. Orca draws the title,
 * heavier than a control's label. Its actions are not drawn here, as a folded section has no room
 * for them (S11): they go in the view's header above it. Whether it is open is the caller's, kept
 * in an atom (persisted when a scenario must open it).
 *
 * `sections` are sections nested in it (the setup view's key suffixes under its environments),
 * drawn after what it holds and `VIEW_GAP` from it, as the view puts its own sections: so every
 * section stands as far from what comes before it, nested or not, and one after a nested section
 * no farther.
 */
export function Section({
  title,
  count,
  open,
  onOpenChange,
  sections,
  children
}: {
  title: string
  count?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  sections?: OrcaNode
  children?: OrcaNode
}) {
  const content = (
    <Box direction="column" gap={SECTION_GAP} paddingY={SECTION_PADDING}>
      {children}
    </Box>
  )
  return (
    <Collapsible title={sectionTitle(title, count)} open={open} onChange={onOpenChange}>
      {sections === undefined || sections === null ? (
        content
      ) : (
        <Box direction="column" gap={VIEW_GAP}>
          {content}
          {sections}
        </Box>
      )}
    </Collapsible>
  )
}

/**
 * Which sections of a view are folded away, by name, in a persisted atom of the view's own (so a
 * scenario can fold one): every section is open until the person folds it.
 */
export type FoldedSections = Atom<Readonly<Record<string, boolean>>>

/** The `open` and `onOpenChange` of the section `name` of a view, kept in its `folded` atom. */
export function folding(folded: FoldedSections, name: string): { open: boolean; onOpenChange: (open: boolean) => void } {
  return { open: read(folded)[name] !== true, onOpenChange: (open) => update(folded, (previous) => ({ ...previous, [name]: !open })) }
}

/** The room between two sections of a view, nested or not, the widest of the rhythm. */
export const VIEW_GAP: Gap = 'md'
/** The room above and below what a section holds, apart from its title. */
export const SECTION_PADDING: Gap = 'sm'
/** The room between two rows or controls of a section. */
export const SECTION_GAP: Gap = 'sm'
/** The room between a control's label and the control, the narrowest. */
export const CONTROL_GAP: Gap = 'xs'

/**
 * The narrowest a control on one line takes beside its label (a text field and its *Save*, a
 * `Select`); narrower, it goes under the label. With the column at its cap a line needs
 * `LABEL_COLUMN_MAX_PX` + 4 + this, 316 px, which Orca's default right sidebar (350 px) holds; a
 * suffix shows whole in what is left to its field, and the ref scrolls in it.
 */
export const FIELD_MIN_WIDTH = 152

/**
 * The width a small label's character is taken to need, in pixels: an upper estimate. Orca measures
 * no text for a panel and a `Box` takes a width only in pixels or a percent, so a label's column is
 * estimated from its characters, on the wide side: Orca's small text measured about 8.5 px a
 * character in the loaded panel (an English label of 11 characters did not fit 7.5).
 */
export const LABEL_CHAR_PX = 9.5
/** The slack every label is given past its characters' estimate, in pixels. */
export const LABEL_SLACK_PX = 6
/** The room a label's column keeps after its text, before the control beside it (with `CONTROL_GAP`, about `md`). */
export const LABEL_GAP_PX = 8

/** The width a label or a word of `characters` is taken to need, its slack included (`LABEL_CHAR_PX`). */
export function labelTextWidth(characters: number): number {
  return Math.ceil(characters * LABEL_CHAR_PX + LABEL_SLACK_PX)
}

/** The longest word of a label, in characters. */
export function longestWord(label: string): number {
  return label.split(/\s+/).reduce((most, word) => Math.max(most, [...word].length), 0)
}

/**
 * The widest a label column is, `LABEL_GAP_PX` included: a label past it wraps at its spaces inside
 * the column. No label's longest word comes near it (the longest, *Development*, is estimated at
 * 111 px), so no word can break, and a line never needs more than the cap and `FIELD_MIN_WIDTH`.
 */
export const LABEL_COLUMN_MAX_PX = 160

/**
 * The label column of the controls on one line of a view: the longest of `labels` in the language
 * drawn, by `labelTextWidth`, plus `LABEL_GAP_PX`, at most `LABEL_COLUMN_MAX_PX` (never narrower
 * than any label's longest word needs). It is a least width: a label under the cap but wider than
 * its estimate pushes its control to the right rather than break a word, and the controls line up
 * whenever the estimate is wide enough, which it is meant to be.
 */
export function labelColumnWidth(labels: readonly string[]): number {
  const whole = labels.reduce((most, label) => Math.max(most, labelTextWidth([...label].length)), 0) + LABEL_GAP_PX
  const word = labels.reduce((most, label) => Math.max(most, labelTextWidth(longestWord(label))), 0) + LABEL_GAP_PX
  return Math.max(Math.min(whole, LABEL_COLUMN_MAX_PX), word)
}

/**
 * A control on one line with its label: the label in its column (at least `column` wide, shared by
 * the controls of a section, so they start at one place) and the control filling the rest of the
 * line to its right edge. A Row has one gap for both directions and a Box pads only all its sides
 * or both of an axis, so the room beside the control is the column's own (`LABEL_GAP_PX` past the
 * label's estimate), and the line's gap, `CONTROL_GAP`, is only what parts the label from the
 * control gone under it when the line cannot hold both (`FIELD_MIN_WIDTH`). The column may grow
 * past `column` to its label's width up to `LABEL_COLUMN_MAX_PX`, past which the label wraps at its
 * spaces; its least width is never past the cap, so a narrow line never overflows sideways.
 */
function fieldLine(label: string, column: number, control: OrcaNode): OrcaNode {
  return (
    <Row align="center" gap={CONTROL_GAP} wrap>
      <Box minWidth={column} maxWidth={Math.max(column, LABEL_COLUMN_MAX_PX)}>
        {controlLabel(label)}
      </Box>
      <Box direction="row" align="center" gap="xs" grow minWidth={FIELD_MIN_WIDTH}>
        {control}
      </Box>
    </Row>
  )
}

function controlLabel(label: string): OrcaNode {
  return (
    <Text size="sm" muted>
      {label}
    </Text>
  )
}

function controlError(error: string): OrcaNode {
  return (
    <Text size="sm" tone={TONES.failed}>
      {error}
    </Text>
  )
}

/**
 * One setting or fact with its one label, small and muted, lighter than the section's title above
 * it. `beside`: a state or a value read at a glance, the label on the left and the value on the
 * right (a text, cut when it does not fit; a `StateBadge`). `column`: a control on one line, the
 * label in the section's label column and the control (a `Select` with its own label hidden)
 * filling the rest of the line, as a `TextField`, so the controls of a section have one shape and
 * start at one place; when the line is too narrow, the control goes under its label. Otherwise the
 * label is above the control (a list of `Checkbox`es), `CONTROL_GAP` from it, closer than the
 * control before. A refusal is said under it, in the failed tone. The setup view uses no `Switch`:
 * Orca's always draws its own label, heavy and bright, and has no `labelHidden`.
 */
export function Control({
  label,
  beside = false,
  column,
  error,
  children
}: {
  label: string
  beside?: boolean
  column?: number
  error?: string
  children?: OrcaNode
}) {
  if (column !== undefined) {
    const line = fieldLine(
      label,
      column,
      <Box grow minWidth={0}>
        {children}
      </Box>
    )
    if (!error) return line
    return (
      <Stack gap={CONTROL_GAP}>
        {line}
        {controlError(error)}
      </Stack>
    )
  }
  if (!beside) {
    return (
      <Stack gap={CONTROL_GAP}>
        {controlLabel(label)}
        {children}
        {error ? controlError(error) : null}
      </Stack>
    )
  }
  const row = (
    <Row justify="between" align="center" gap="sm">
      <Text size="sm" muted truncate>
        {label}
      </Text>
      {typeof children === 'string' || typeof children === 'number' ? <Text truncate>{String(children)}</Text> : children}
    </Row>
  )
  if (!error) return row
  return (
    <Stack gap="none">
      {row}
      {controlError(error)}
    </Stack>
  )
}

/**
 * A value computed from what a view reads, computed again only when one of its inputs changed.
 * Orca's `derived` is no cache: each `read` of it calls its function again, so a list built in one
 * (a tree of thousands of scripts) was built on every draw, whatever changed. `inputs` reads every
 * value `compute` depends on (so the draw still follows them) and returns them; `compute` runs only
 * when one of them is not the same value as last time (`Object.is`: atoms are replaced, never
 * changed in place), and reads them again itself. Only the last result is kept.
 */
export function memo<T>(inputs: () => readonly unknown[], compute: () => T): () => T {
  let last: { keys: readonly unknown[]; value: T } | null = null
  return () => {
    const keys = inputs()
    if (last && last.keys.length === keys.length && last.keys.every((value, i) => Object.is(value, keys[i]))) return last.value
    const value = compute()
    last = { keys, value }
    return value
  }
}
