// The SFCC sidebar panel: a bar with one view per delivered piece that has something to show,
// a compact line with the state of the four environments (and of b2c, only when it is missing),
// the active view under it, and a setup view that says that state and how to fix it, and holds the
// plugin's own settings (src/core/settings.ts), kept per project by the worker. While no piece has
// a view, the setup view is the whole panel and there is no bar. Every text comes from
// src/core/i18n.ts or the piece's own table, in Orca's language. It never shows a host or a
// credential, and no path but the b2c path the person typed (the home folder as `~`), in its own
// field and with no example path; of dw.json, only the names of the sandboxes its `configs` lists.
//
// What the panel knows of a piece is its section (src/panel/sections.ts): the name, whether it is
// delivered and has a view, what it listens to and what it draws. Nothing here names a piece.
import { atom, Box, Button, Checkbox, env, IconButton, read, Row, Select, set, Skeleton, Separator, Stack, type IconName, type OrcaNode, type PanelContext } from 'orca'
import { CORE_MESSAGES, t, wordError, type CoreMessageKey } from '../core/i18n'
import { ROLES, type ConfigState, type Role, type RoleState } from '../core/instances'
import type { PanelSection, PieceId } from '../core/piece'
import { ERRORS_INTERVALS, LOG_FILES, MAX_B2C_PATH, MAX_REF, MAX_SUFFIX, type ProjectValues } from '../core/settings'
import type { CoreStatus } from '../protocol'
import { plugin } from './bridge'
import { lastView, openView, readSetupWith } from './navigation'
import { SECTIONS } from './sections'
import { Control, ErrorState, labelColumnWidth, Notice, NoticeLine, NOTICE_MAX_CHARS, RichRow, Section, StateBadge, TextField, TONES, ViewHeader, VIEW_GAP, type IconAction, type StateTone } from './ui'
import { BAR_KEY, FAILED_VIEW_KEY, SETUP_FOLDED_KEY, SETUP_VIEW, SUFFIXES_OPEN_KEY, viewBoxKey } from './views'

const status = atom<CoreStatus | null>(null)
const loading = atom(false)
/** An error code, the worker's or the host's, worded when drawn. The next good answer clears it. */
const problem = atom<string | null>(null)
/**
 * The pieces whose section could not start. Nothing clears it but opening the panel again: a
 * section that did not start listens to nothing, so what it would draw is not to be trusted.
 */
const broken = atom<readonly PieceId[]>([])
/** What is typed in a text field of the settings and not kept yet, by setting. */
const drafts = atom<Readonly<Record<string, string>>>({})
/** The code of the last refusal of each setting, by setting, until it is set again. */
const settingErrors = atom<Readonly<Record<string, string>>>({})
/** The setting on its way to the worker, if any. */
const saving = atom<string | null>(null)
/** Whether the key suffixes are unfolded; kept, so a scenario can open them. */
const suffixesOpen = atom<boolean>(SUFFIXES_OPEN_KEY, false, { persist: 'plugin' })
/**
 * The view whose `render` threw last, kept across runs: opening the panel on it again would only
 * show the same failure, so the next open goes to the setup view instead. A good render clears it.
 */
const failedView = atom<string | null>(FAILED_VIEW_KEY, null, { persist: 'plugin' })
/** Raised by *Try again* on a view whose render threw, so the view is drawn again. */
const attempt = atom(0)
/** A choice of sandbox on its way to the worker. */
const choosing = atom(false)

const ROLE_KEYS: Record<Role, CoreMessageKey> = {
  sandbox: 'roleSandbox',
  development: 'roleDevelopment',
  staging: 'roleStaging',
  production: 'roleProduction'
}

const ROLE_SHORT_KEYS: Record<Role, CoreMessageKey> = {
  sandbox: 'roleShortSandbox',
  development: 'roleShortDevelopment',
  staging: 'roleShortStaging',
  production: 'roleShortProduction'
}

/**
 * Each state of an environment: its words, its tone, so colour is never the only sign its icon,
 * and, when it is not ready, why in a few words.
 */
const ROLE_STATES: Record<RoleState, { key: CoreMessageKey; tone: StateTone; icon: IconName; reason: CoreMessageKey | null }> = {
  ready: { key: 'roleReady', tone: 'ok', icon: 'check', reason: null },
  incomplete: { key: 'roleIncomplete', tone: 'attention', icon: 'warning', reason: 'incompleteReason' },
  absent: { key: 'roleAbsent', tone: 'off', icon: 'remove', reason: 'absentReason' }
}

const CONFIG_STATES: Record<ConfigState, { key: CoreMessageKey; tone: StateTone }> = {
  ok: { key: 'configOk', tone: 'ok' },
  missing: { key: 'configMissing', tone: 'attention' },
  invalid: { key: 'configInvalid', tone: 'failed' }
}

function text(key: CoreMessageKey, vars?: Record<string, string | number>): string {
  return t(CORE_MESSAGES, env.locale, key, vars)
}

/** The code of a rejection; one without a code is the panel's own `action_failed`. */
function codeOf(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'action_failed'
}

/** A record without one key. */
function without(record: Readonly<Record<string, string>>, key: string): Readonly<Record<string, string>> {
  if (!(key in record)) return record
  const { [key]: _gone, ...rest } = record
  return rest
}

/**
 * Takes a new setup in: what was typed for another project's settings (another scope's token,
 * whatever the workspace is called) is dropped with them.
 */
function adopt(next: CoreStatus): void {
  if ((read(status)?.settings?.token ?? null) !== (next.settings?.token ?? null)) {
    set(drafts, {})
    set(settingErrors, {})
  }
  set(status, next)
}

/** Reads the setup; `recheck` reads b2c's version again too (the refresh, b2c's *Check again*). */
async function load({ recheck = false }: { recheck?: boolean } = {}): Promise<void> {
  set(loading, true)
  try {
    adopt(await plugin.request('core.status', recheck ? { locale: env.locale, recheck: true } : { locale: env.locale }, { timeoutMs: 60_000 }))
    set(problem, null)
  } catch (error) {
    set(problem, codeOf(error))
  } finally {
    set(loading, false)
  }
}

/**
 * Sets one setting. Kept: the setup comes back with it. Refused: the control goes back to the value
 * kept, and the refusal is said beside it until the setting is set again.
 */
async function setSetting(key: string, value: string | number | boolean | string[]): Promise<void> {
  set(saving, key)
  // The project whose values the view showed: the worker refuses the write for any other.
  const token = read(status)?.settings?.token ?? ''
  try {
    adopt(await plugin.request('core.setSetting', key === 'b2cPath' ? { key, value } : { key, value, token }, { timeoutMs: 60_000 }))
    set(settingErrors, without(read(settingErrors), key))
  } catch (error) {
    const code = codeOf(error)
    if (code === 'settings_scope_changed') {
      // Another project is worked on now: the view shows its own settings, and nothing was kept.
      set(drafts, {})
      set(settingErrors, {})
      await load()
    } else {
      set(settingErrors, { ...read(settingErrors), [key]: code })
    }
  } finally {
    set(drafts, without(read(drafts), key))
    set(saving, null)
  }
}

/** Chooses the sandbox the sandbox role reads: a name of `configs`, or null for the plain keys. */
async function chooseSandbox(name: string | null): Promise<void> {
  set(choosing, true)
  // The file whose names were shown: the worker refuses the choice for any other.
  const file = read(status)?.sandbox?.file ?? ''
  try {
    set(status, await plugin.request('core.chooseSandbox', { name, file }, { timeoutMs: 60_000 }))
    set(problem, null)
  } catch (error) {
    const code = codeOf(error)
    // Refused: the setup is read again, so the view shows the file now worked on and its choice;
    // a name no longer listed also says why.
    if (code === 'sandbox_file_changed' || code === 'sandbox_not_found') await load()
    if (code !== 'sandbox_file_changed') set(problem, code)
  } finally {
    set(choosing, false)
  }
}

/** Whether the sandbox chosen is one the file no longer lists. */
function sandboxMissing(current: CoreStatus | null): boolean {
  const chosen = current?.sandbox?.chosen ?? null
  return chosen !== null && !(current?.sandbox?.names ?? []).includes(chosen)
}

/**
 * What is known of b2c, as drawn: found; a first read of its version still running; slow to answer
 * (`b2c_timeout` with no version known), which is not missing; or missing (any other reason).
 */
type B2cShown = 'found' | 'checking' | 'slow' | 'missing'

function b2cShown(value: CoreStatus['b2c']): B2cShown {
  if (value.found) return 'found'
  if (value.checking) return 'checking'
  return value.reason === 'b2c_timeout' ? 'slow' : 'missing'
}

/** What needs the person's attention first, worded in a few words for the status line. */
type Attention = { key: CoreMessageKey; tone: StateTone }

function attentionOf(current: CoreStatus | null, failure: string | null, failedPieces: number): Attention | null {
  if (failure) return { key: 'attentionUnreadable', tone: 'failed' }
  if (current?.config === 'invalid') return { key: 'attentionConfigInvalid', tone: 'failed' }
  if (current && b2cShown(current.b2c) === 'missing') return { key: 'attentionB2c', tone: 'failed' }
  if (failedPieces > 0) return { key: 'attentionPiece', tone: 'failed' }
  if (current && b2cShown(current.b2c) === 'slow') return { key: 'attentionB2cSlow', tone: 'attention' }
  if (current?.config === 'missing') return { key: 'attentionConfigMissing', tone: 'attention' }
  if (current?.config === 'ok' && sandboxMissing(current)) return { key: 'attentionSandboxMissing', tone: 'attention' }
  if (current && ROLES.some((role) => current.instances[role] === 'incomplete')) return { key: 'attentionIncomplete', tone: 'attention' }
  return null
}

/**
 * One fact of the status line as a small button that opens the setup view: an icon and a short
 * name, with the whole state in its tooltip (`Development: Not configured`). The icon says the
 * state without colour; the tone adds it where Orca draws one.
 */
function StatusChip({ name, tooltip, icon, tone, onPress }: { name: string; tooltip: string; icon: IconName; tone: StateTone; onPress: () => void }) {
  return (
    <Button size="xs" variant="ghost" tone={TONES[tone]} icon={icon} tooltip={tooltip} onPress={onPress}>
      {name}
    </Button>
  )
}

/**
 * The line under the bar: each environment as a `StatusChip`; b2c only when it is missing or slow
 * to answer (its version is in the setup view); and, when something needs attention, what in a
 * few words and a button to the setup view (Orca's buttons take no warning tone, so the words go in
 * a badge); then the refresh, while a piece's view is open, unless its header has one of its own
 * (`refreshes`), which reads the setup too, as the setup view's header has.
 */
function StatusLine({
  current,
  failure,
  busy,
  attention,
  onAttention,
  refresh
}: {
  current: CoreStatus | null
  failure: string | null
  busy: boolean
  attention: Attention | null
  onAttention?: () => void
  refresh: boolean
}) {
  const toSetup = () => set(lastView, SETUP_VIEW)
  let state: OrcaNode = null
  if (current) {
    state = [
      ...ROLES.map((role) => {
        const roleState = ROLE_STATES[current.instances[role]]
        return (
          <StatusChip
            key={role}
            name={text(ROLE_SHORT_KEYS[role])}
            tooltip={text('stateTooltip', { name: text(ROLE_KEYS[role]), state: text(roleState.key) })}
            icon={roleState.icon}
            tone={roleState.tone}
            onPress={toSetup}
          />
        )
      }),
      b2cChip(current.b2c, toSetup)
    ]
  } else if (!failure) {
    // A skeleton has no width of its own: the box gives it room in the line.
    state = (
      <Box key="loading" grow minWidth={96}>
        <Skeleton lines={1} label={text('loading')} />
      </Box>
    )
  }
  // One row that wraps item by item; the growing box keeps the buttons on the right.
  return (
    <Row align="center" gap="xs" wrap>
      {state}
      <Box grow />
      {attention ? <StateBadge tone={attention.tone}>{text(attention.key)}</StateBadge> : null}
      {attention && onAttention ? <IconButton icon="settings" size="sm" variant="ghost" label={text('openSetup')} onPress={onAttention} /> : null}
      {refresh ? <IconButton icon="refresh" size="sm" variant="ghost" label={text('refresh')} disabled={busy} onPress={refreshAction(busy).onPress} /> : null}
    </Row>
  )
}

/** The status line's b2c: only when it is missing or slow to answer, each with its own icon. */
function b2cChip(value: CoreStatus['b2c'], toSetup: () => void): OrcaNode {
  const shown = b2cShown(value)
  if (shown !== 'missing' && shown !== 'slow') return null
  const slow = shown === 'slow'
  return (
    <StatusChip
      key="b2c"
      name={text('b2cShort')}
      tooltip={text('stateTooltip', { name: text('b2c'), state: text(slow ? 'b2cSlow' : 'b2cMissing') })}
      icon={slow ? 'warning' : 'close'}
      tone={slow ? 'attention' : 'failed'}
      onPress={toSetup}
    />
  )
}

function FailedSection({ section, locale }: { section: PanelSection; locale: string }) {
  return <Notice tone="failed" title={text('sectionFailedTitle', { piece: section.title(locale) })} detail={text('sectionFailedBody')} />
}

/** The sections of the setup view, each folded or not by the person; kept, so a scenario can fold one. */
type SetupSection = 'workspace' | 'environments' | 'sandbox' | 'b2c' | 'errors' | 'analysis' | 'pieces'

/** The setup sections folded away, by name; every section is open until folded. */
const setupFolded = atom<Readonly<Partial<Record<SetupSection, boolean>>>>(SETUP_FOLDED_KEY, {}, { persist: 'plugin' })

/** A section of the setup view, open unless the person folded it. */
function SetupPart({ name, title, count, sections, children }: { name: SetupSection; title: string; count?: number; sections?: OrcaNode; children?: OrcaNode }) {
  const folded = read(setupFolded)
  return (
    <Section title={title} count={count} open={folded[name] !== true} onOpenChange={(open) => set(setupFolded, { ...read(setupFolded), [name]: !open })} sections={sections}>
      {children}
    </Section>
  )
}

/**
 * Each environment on one line, its name and its state beside it (said once, in the pill), and,
 * when it is not ready, why in a few words under it; then the suffix of its keys, a section of its
 * own, folded away. Checking again is the header's refresh.
 */
function Environments({ current, busy, column }: { current: CoreStatus; busy: boolean; column: number }) {
  return (
    <SetupPart name="environments" title={text('instances')} count={ROLES.length} sections={<Suffixes current={current} busy={busy} column={column} />}>
      {ROLES.map((role) => {
        const state = ROLE_STATES[current.instances[role]]
        // Without a file, every environment is absent for the same reason, said once above.
        const missing = role === 'sandbox' && sandboxMissing(current)
        const reason = state.reason && current.config === 'ok' ? text(missing ? 'sandboxNotFoundReason' : state.reason) : undefined
        return <RichRow key={role} title={text(ROLE_KEYS[role])} subtitle={reason} pills={[{ label: text(state.key), tone: state.tone }]} />
      })}
    </SetupPart>
  )
}

/** The settings typed in a text field. */
type TextSettingKey = 'developmentSuffix' | 'stagingSuffix' | 'productionSuffix' | 'metadataRef' | 'b2cPath'

/**
 * A setting typed in a field: what is typed is kept only on Enter or *Save*, never on each key; the
 * value kept shows again once it is saved or refused, and a refusal is said under the field.
 */
function SettingText({
  name,
  label,
  kept,
  maxLength,
  disabled,
  labelColumn
}: {
  name: TextSettingKey
  label: string
  kept: string
  maxLength: number
  disabled: boolean
  labelColumn?: number
}) {
  const draft = read(drafts)[name]
  const error = read(settingErrors)[name]
  const save = (typed: string) => {
    if (typed.trim() === kept) set(drafts, without(read(drafts), name))
    else void setSetting(name, typed)
  }
  return (
    <TextField
      label={label}
      value={draft ?? kept}
      error={error ? wordError(env.locale, error) : undefined}
      maxLength={maxLength}
      disabled={disabled}
      dirty={draft !== undefined && draft.trim() !== kept}
      saveLabel={text('save')}
      labelColumn={labelColumn}
      onChange={(typed) => set(drafts, { ...read(drafts), [name]: typed })}
      onSave={save}
    />
  )
}

/** The refusal of a setting, worded, until it is set again; or nothing. */
function refusalOf(name: string): string | undefined {
  const error = read(settingErrors)[name]
  return error ? wordError(env.locale, error) : undefined
}

/** Whether the settings of the project cannot be changed now: kept nowhere, or something on its way. */
function settingsDisabled(current: CoreStatus, busy: boolean): boolean {
  return busy || read(saving) !== null || !current.settings?.kept || current.settings.token === null
}

/** The suffix settings, each with the environment that names its label. */
const SUFFIXES: readonly [TextSettingKey & keyof ProjectValues, CoreMessageKey][] = [
  ['developmentSuffix', 'roleDevelopment'],
  ['stagingSuffix', 'roleStaging'],
  ['productionSuffix', 'roleProduction']
]

/** Whether the setup view draws the b2c path's field: while b2c is not found, or a path is set. */
function b2cPathShown(current: CoreStatus): boolean {
  const path = current.settings?.b2cPath ?? null
  return path !== null && (b2cShown(current.b2c) === 'missing' || path !== '')
}

/**
 * The one label column of the setup view: as wide as the longest label of every control on one
 * line the view draws, in the language drawn (the suffixes, Read errors, Read metadata, Metadata
 * location, and the b2c path when it shows), so every one starts at the same place down the view.
 */
function setupColumn(current: CoreStatus): number {
  const labels: string[] = []
  if (current.settings) labels.push(...SUFFIXES.map(([, label]) => text(label)), text('errorsInterval'), text('readMetadataRef'), text('metadataRef'))
  if (b2cPathShown(current)) labels.push(text('b2cPath'))
  return labelColumnWidth(labels)
}

/** The suffix of each environment's keys of dw.json, folded away: rarely changed. */
function Suffixes({ current, busy, column }: { current: CoreStatus; busy: boolean; column: number }) {
  const own = current.settings
  if (!own) return null
  const disabled = settingsDisabled(current, busy)
  return (
    <Section title={text('suffixesTitle')} open={read(suffixesOpen)} onOpenChange={(open) => set(suffixesOpen, open)}>
      {SUFFIXES.map(([name, label]) => (
        <SettingText key={name} name={name} label={text(label)} kept={String(own.values[name])} maxLength={MAX_SUFFIX} disabled={disabled} labelColumn={column} />
      ))}
    </Section>
  )
}

/** How often the sandbox's log is read on its own, and which of its files. */
function ErrorReads({ current, busy, column }: { current: CoreStatus; busy: boolean; column: number }) {
  const own = current.settings
  if (!own) return null
  const disabled = settingsDisabled(current, busy)
  const files = own.values.errorsFilter
  const options = ERRORS_INTERVALS.map((minutes) => ({ value: String(minutes), label: minutes === 0 ? text('errorsIntervalOff') : text('errorsIntervalEvery', { minutes }) }))
  return (
    <SetupPart name="errors" title={text('errorsGroup')}>
      <Control label={text('errorsInterval')} column={column} error={refusalOf('errorsInterval')}>
        <Select
          label={text('errorsInterval')}
          labelHidden
          value={String(own.values.errorsInterval)}
          options={options}
          disabled={disabled}
          onChange={(value) => {
            if (Number(value) !== own.values.errorsInterval) void setSetting('errorsInterval', Number(value))
          }}
        />
      </Control>
      <Control label={text('errorsFiles')} error={refusalOf('errorsFilter')}>
        {LOG_FILES.map((file) => (
          <Checkbox
            key={file}
            label={text(`logFile.${file}` as CoreMessageKey)}
            description={file}
            checked={files.includes(file)}
            disabled={disabled}
            onChange={(checked) => void setSetting('errorsFilter', checked ? [...files, file] : files.filter((other) => other !== file))}
          />
        ))}
      </Control>
    </SetupPart>
  )
}

/**
 * Whether the engine reads the metadata ref, a choice (Orca's switch always draws its own label,
 * heavy and bright), and where: the field keeps it while it is not read. Both on one line with their
 * labels, in the view's label column.
 */
function Metadata({ current, busy, column }: { current: CoreStatus; busy: boolean; column: number }) {
  const own = current.settings
  if (!own) return null
  const disabled = settingsDisabled(current, busy)
  return (
    <SetupPart name="analysis" title={text('metadataGroup')}>
      <Control label={text('readMetadataRef')} column={column} error={refusalOf('readMetadataRef')}>
        <Select
          label={text('readMetadataRef')}
          labelHidden
          value={own.values.readMetadataRef ? 'read' : 'skip'}
          options={[
            { value: 'read', label: text('metadataRead') },
            { value: 'skip', label: text('metadataSkip') }
          ]}
          disabled={disabled}
          onChange={(value) => {
            if ((value === 'read') !== own.values.readMetadataRef) void setSetting('readMetadataRef', value === 'read')
          }}
        />
      </Control>
      <SettingText name="metadataRef" label={text('metadataRef')} kept={own.values.metadataRef} maxLength={MAX_REF} disabled={disabled} labelColumn={column} />
    </SetupPart>
  )
}

/**
 * The option of a name chosen that the file no longer lists, held to `NOTICE_MAX_CHARS` in any
 * language: a name of up to `MAX_SANDBOX_NAME` characters is cut, with an ellipsis, to fit.
 */
export function sandboxNotListedLabel(locale: string, name: string): string {
  const whole = t(CORE_MESSAGES, locale, 'sandboxNotListed', { name })
  if (whole.length <= NOTICE_MAX_CHARS) return whole
  const room = Math.max(1, NOTICE_MAX_CHARS - (whole.length - name.length) - 1)
  return t(CORE_MESSAGES, locale, 'sandboxNotListed', { name: `${name.slice(0, room)}…` })
}

/** `key` of the core texts with `{name}`, cut with an ellipsis so the whole fits `NOTICE_MAX_CHARS`. */
function boundedWithName(locale: string, key: CoreMessageKey, name: string): string {
  const whole = t(CORE_MESSAGES, locale, key, { name })
  if (whole.length <= NOTICE_MAX_CHARS) return whole
  const room = Math.max(1, NOTICE_MAX_CHARS - (whole.length - name.length) - 1)
  return t(CORE_MESSAGES, locale, key, { name: `${name.slice(0, room)}…` })
}

/**
 * How the plain keys' sandbox is offered: by the name the file gives it (a top-level `name`), or
 * "dw.json keys" without one. When that name is also the name of an entry of `configs`, it is
 * "<name> (dw.json keys)", so the two are told apart; the choice itself is never ambiguous, its
 * value is the plain keys' own. Held to `NOTICE_MAX_CHARS`.
 */
export function sandboxPlainLabel(locale: string, plain: string | null | undefined, names: readonly string[]): string {
  if (!plain) return t(CORE_MESSAGES, locale, 'sandboxPlainKeys')
  return names.includes(plain) ? boundedWithName(locale, 'sandboxPlainNamed', plain) : plain
}

/** The longest label of a button, as the panel's rules have it (*Words*). */
export const LABEL_MAX_CHARS = 24

/**
 * The button back to the plain keys: "Use <name>" when the file names them and it fits a label;
 * else "Use dw.json keys", which always does. A button has no `truncate`, so a long name is not
 * cut into it: the words change instead.
 */
export function sandboxUseLabel(locale: string, plain: string | null | undefined): string {
  const named = plain ? t(CORE_MESSAGES, locale, 'sandboxUseNamed', { name: plain }) : null
  return named && named.length <= LABEL_MAX_CHARS ? named : t(CORE_MESSAGES, locale, 'sandboxUsePlain')
}

/** The values of the sandbox choice: the plain keys, or `name:` and an entry's name (never empty). */
const PLAIN_KEYS_OPTION = 'keys'
const NAME_OPTION = 'name:'

/**
 * Which sandbox the sandbox role reads, when the file lists others under `configs`: its plain keys
 * (the default) or one entry, by name. A name chosen that the file no longer lists is said with a
 * notice whose button goes back to the plain keys.
 */
function SandboxChoice({ current, busy }: { current: CoreStatus; busy: boolean }) {
  const choice = current.sandbox
  if (!choice || current.config !== 'ok' || (choice.names.length === 0 && choice.chosen === null)) return null
  const missing = sandboxMissing(current)
  const disabled = busy || read(choosing)
  const options = [
    { value: PLAIN_KEYS_OPTION, label: sandboxPlainLabel(env.locale, choice.plain, choice.names) },
    ...choice.names.map((name) => ({ value: `${NAME_OPTION}${name}`, label: name })),
    ...(missing && choice.chosen !== null ? [{ value: `${NAME_OPTION}${choice.chosen}`, label: sandboxNotListedLabel(env.locale, choice.chosen), disabled: true }] : [])
  ]
  const onChange = (value: string) => {
    const name = value.startsWith(NAME_OPTION) ? value.slice(NAME_OPTION.length) : null
    if (name !== choice.chosen) void chooseSandbox(name)
  }
  return (
    <SetupPart name="sandbox" title={text('sandboxGroup')}>
      {/* The section's title is its one label shown: "Sandbox to use" stacked under "Sandbox"
          would say it twice. The choice keeps it for screen readers. */}
      <Select
        label={text('sandboxChoice')}
        labelHidden
        value={choice.chosen === null ? PLAIN_KEYS_OPTION : `${NAME_OPTION}${choice.chosen}`}
        options={options}
        disabled={disabled}
        onChange={onChange}
      />
      {missing ? (
        <Notice
          tone="attention"
          title={text('sandboxMissingTitle')}
          detail={text('sandboxMissingFix')}
          action={{ label: sandboxUseLabel(env.locale, choice.plain), disabled, onPress: () => void chooseSandbox(null) }}
        />
      ) : null}
    </SetupPart>
  )
}

const ACTIVE_REASONS = { uploading: 'activeUploading', focused: 'activeFocused', kept: 'activeKept' } as const

/**
 * The workspace dw.json is read from (the view's header names it): why it is the one, in a few
 * words (a worker that does not say leaves it out); the state of its dw.json, and how to fix one
 * that cannot be used; and whether the settings below can be kept for its project.
 */
function WorkspacePart({ config, busy, workspace, kept, unknown, stale }: { config: ConfigState; busy: boolean; workspace: CoreStatus['workspace']; kept: boolean; unknown: boolean; stale: boolean }) {
  const recheck = { label: text('recheck'), icon: 'refresh' as const, disabled: busy, onPress: () => void load() }
  return (
    <SetupPart name="workspace" title={text('workspaceGroup')}>
      {workspace ? (
        <Control label={text('activeReason')} beside>
          {text(ACTIVE_REASONS[workspace.reason])}
        </Control>
      ) : null}
      <Control label={text('configFile')} beside>
        <StateBadge tone={CONFIG_STATES[config].tone}>{text(CONFIG_STATES[config].key)}</StateBadge>
      </Control>
      {config === 'invalid' ? <Notice tone="failed" title={text('configInvalidTitle')} detail={text('configInvalidFix')} action={recheck} /> : null}
      {config === 'missing' ? <Notice tone="attention" title={text('configMissingTitle')} detail={text('configMissingFix')} action={recheck} /> : null}
      {unknown || stale ? (
        // Why the settings cannot be changed now, and a way to ask Orca again.
        <NoticeLine tone="attention" text={text(unknown ? 'settingsUnknown' : 'settingsStale')} action={{ label: text('recheck'), icon: 'refresh', disabled: busy, onPress: () => void load() }} />
      ) : kept ? null : (
        <NoticeLine tone="off" text={text('settingsNotKept')} />
      )}
    </SetupPart>
  )
}

const B2C_BADGES: Record<B2cShown, { key: CoreMessageKey; tone: StateTone }> = {
  found: { key: 'b2cFoundNoVersion', tone: 'ok' },
  checking: { key: 'b2cChecking', tone: 'busy' },
  slow: { key: 'b2cSlow', tone: 'attention' },
  missing: { key: 'b2cMissing', tone: 'failed' }
}

/**
 * b2c found, with its version; its version still being read; slow to answer, with a way to check
 * again; or not found, why, and how to fix it: a field for its path, kept for this machine. The
 * field shows while b2c is not found, or while a path is set, so it can be cleared; b2c slow to
 * answer is no reason to show it.
 */
function B2cState({ current, busy, column }: { current: CoreStatus; busy: boolean; column: number }) {
  const value = current.b2c
  const path = current.settings?.b2cPath ?? null
  const shown = b2cShown(value)
  const badge = B2C_BADGES[shown]
  const state = shown === 'found' && value.version ? text('b2cFound', { version: value.version }) : text(badge.key)
  const recheck = { label: text('recheck'), icon: 'refresh' as const, disabled: busy, onPress: () => void load({ recheck: true }) }
  return (
    <SetupPart name="b2c" title={text('b2c')}>
      <Control label={text('configState')} beside>
        <StateBadge tone={badge.tone}>{state}</StateBadge>
      </Control>
      {shown === 'missing' ? (
        <Notice tone="failed" title={text('b2cMissingTitle')} detail={`${wordError(env.locale, value.reason ?? 'b2c_not_found')} ${text('b2cMissingFix')}`} action={recheck} />
      ) : shown === 'slow' ? (
        <Notice tone="attention" title={text('b2cSlowTitle')} detail={text('b2cSlowFix')} action={recheck} />
      ) : null}
      {path !== null && b2cPathShown(current) ? <SettingText name="b2cPath" label={text('b2cPath')} kept={path} maxLength={MAX_B2C_PATH} disabled={busy || read(saving) !== null} labelColumn={column} /> : null}
    </SetupPart>
  )
}

/** The delivered pieces, and any whose section did not start, each on one line with its state. */
function Pieces({ sections, failed, locale }: { sections: readonly PanelSection[]; failed: readonly PieceId[]; locale: string }) {
  const listed = sections.filter((section) => section.delivered || failed.includes(section.id))
  if (listed.length === 0) return null
  return (
    <SetupPart name="pieces" title={text('pieces')} count={listed.length}>
      {listed.map((section) => {
        const pill: { label: string; tone: StateTone } = failed.includes(section.id) ? { label: text('pieceFailed'), tone: 'failed' } : { label: text('pieceDelivered'), tone: 'ok' }
        // Led by the piece's own icon, as its button in the bar, which opens its view the same way.
        const name = section.title(locale)
        const opens = section.delivered && section.hasView
        const lead = { icon: section.icon, label: opens ? text('openPiece', { name }) : name, onPress: opens ? () => openView(section.id) : undefined }
        return <RichRow key={section.id} lead={lead} title={name} pills={[pill]} />
      })}
    </SetupPart>
  )
}

/** The refresh: reads the setup again, b2c's version with it. */
function refreshAction(busy: boolean): IconAction {
  return { icon: 'refresh', label: text('refresh'), disabled: busy, onPress: () => void load({ recheck: true }) }
}

/**
 * The setup view: a header naming the workspace the plugin works on, with the refresh; why the
 * setup cannot be read, if so; then a section per part of the setup, each one folding.
 */
function SetupView({ sections, failed, locale, busy }: { sections: readonly PanelSection[]; failed: readonly PieceId[]; locale: string; busy: boolean }) {
  const current = read(status)
  const failure = read(problem)
  const workspace = current?.workspace
  // One label column for every control on one line, so they all start at one place down the view.
  const column = current ? setupColumn(current) : 0
  return (
    <Stack gap={VIEW_GAP}>
      <ViewHeader title={text('setup')} subtitle={workspace === undefined ? undefined : workspace ? workspace.name : text('activeNone')} actions={[refreshAction(busy)]} />
      {failure ? <ErrorState title={text('errorTitle')} message={wordError(locale, failure)} retryLabel={text('tryAgain')} busy={busy} onRetry={() => void load()} /> : null}
      {sections
        .filter((section) => failed.includes(section.id))
        .map((section) => (
          <FailedSection key={section.id} section={section} locale={locale} />
        ))}
      {current ? (
        <Stack gap={VIEW_GAP}>
          <WorkspacePart config={current.config} busy={busy} workspace={current.workspace} kept={current.settings?.kept ?? true} unknown={current.settings?.unknown === true} stale={current.settings?.stale === true} />
          <Environments current={current} busy={busy} column={column} />
          <SandboxChoice current={current} busy={busy} />
          <B2cState current={current} busy={busy} column={column} />
          <ErrorReads current={current} busy={busy} column={column} />
          <Metadata current={current} busy={busy} column={column} />
          <Pieces sections={sections} failed={failed} locale={locale} />
        </Stack>
      ) : failure ? null : (
        <Skeleton lines={4} label={text('loading')} />
      )}
    </Stack>
  )
}

/** An element as Orca's runtime builds it: what `drawNow` needs of it. */
type DrawnElement = { readonly $$typeof: symbol; readonly type: unknown; readonly props: Record<string, unknown>; readonly key?: unknown }

function isDrawnElement(node: unknown): node is DrawnElement {
  return typeof node === 'object' && node !== null && '$$typeof' in node && 'type' in node && 'props' in node
}

/**
 * The tree a section returned, with the components in it already called. Orca calls them only
 * once the panel's draw has returned, so a component that throws would escape `PieceView`'s guard
 * and blank the whole panel; calling them here, as Orca would (components have no hooks), lets the
 * guard catch it. Anything that does not look like an element is left for Orca to judge.
 */
function drawNow(node: OrcaNode, depth = 0): OrcaNode {
  if (depth > 256) return node
  if (Array.isArray(node)) return node.map((child: OrcaNode) => drawNow(child, depth + 1))
  if (!isDrawnElement(node)) return node
  if (typeof node.type === 'function') {
    const drawn = drawNow((node.type as (props: Record<string, unknown>) => OrcaNode)(node.props), depth + 1)
    // A key given to the component (a row of a list) stays on what it drew.
    return node.key !== undefined && node.key !== null && isDrawnElement(drawn) && (drawn.key === undefined || drawn.key === null) ? ({ ...drawn, key: node.key } as OrcaNode) : drawn
  }
  if (!('children' in node.props)) return node
  return { ...node, props: { ...node.props, children: drawNow(node.props.children as OrcaNode, depth + 1) } } as OrcaNode
}

/**
 * Orca's own limits on one panel's tree, and how it counts toward them (`plugin-declarative-tree`
 * and `plugin-declarative-limits` of Orca's shared code): each node costs
 * `NODE_BYTES` and the length of `JSON.stringify` of its props as sent (escapes included; children,
 * key and ref left out; a handler sent as `{"$callback":"<id>"}`), each text `TEXT_BYTES` and its
 * length, and a text counts as a node too. Past either limit Orca refuses the whole panel, and
 * every draw after it.
 */
export const ORCA_LIMITS = { bytes: 512 * 1024, nodes: 5000 } as const
const NODE_BYTES = 32
const TEXT_BYTES = 8
/** A handler as Orca sends it: `{"$callback":"<id>"}`, its id a hash with, at most, a short suffix. */
const CALLBACK_BYTES = 40

/**
 * What one view may take of Orca's limits: close to them, so an ordinary view is never refused,
 * and under them by what the bar, the status line and a setup view can take.
 */
export const VIEW_BUDGET = { bytes: 448 * 1024, nodes: 4500 } as const

/** A drawn element, as the shell sees it once its components were called (`drawNow`). */
type Element = { readonly type: unknown; readonly props: Record<string, unknown>; readonly key?: unknown }

function isElement(node: unknown): node is Element {
  return typeof node === 'object' && node !== null && !Array.isArray(node) && 'type' in node && 'props' in node
}

/** The length of a node's props as Orca receives them. */
function propsBytes(props: Record<string, unknown>): number {
  const sent: Record<string, unknown> = {}
  let callbacks = 0
  for (const [name, value] of Object.entries(props)) {
    if (name === 'children' || name === 'ref' || name === 'key' || value === undefined) continue
    if (typeof value === 'function') callbacks += 1
    else sent[name] = value
  }
  let length: number
  try {
    length = JSON.stringify(sent).length
  } catch {
    // Not JSON: Orca would refuse it anyway, so it counts as too large.
    return Number.POSITIVE_INFINITY
  }
  return length + callbacks * CALLBACK_BYTES
}

/**
 * The bytes and nodes a tree counts toward Orca's limits, by Orca's own rule. It stops once
 * `stopAt` is passed, so a huge tree costs no more to measure than a small one.
 */
export function treeCost(node: unknown, stopAt: { bytes: number; nodes: number } = ORCA_LIMITS): { bytes: number; nodes: number } {
  let bytes = 0
  let nodes = 0
  const stack: unknown[] = [node]
  while (stack.length > 0) {
    const item = stack.pop()
    if (item === null || item === undefined || typeof item === 'boolean') continue
    if (typeof item === 'string' || typeof item === 'number') {
      nodes += 1
      bytes += TEXT_BYTES + String(item).length
    } else if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i--) stack.push(item[i])
    } else if (isElement(item)) {
      nodes += 1
      bytes += NODE_BYTES + (typeof item.type === 'string' ? propsBytes(item.props) : String(item.type).length)
      // An element holds its children in its props; a tree as sent (or as a test draws it) beside them.
      if ('children' in item.props) stack.push(item.props.children)
      else if ('children' in item) stack.push((item as { children?: unknown }).children)
    }
    if (bytes > stopAt.bytes || nodes > stopAt.nodes) break
  }
  return { bytes, nodes }
}

/** Whether a view's tree passes its share of Orca's limits (`VIEW_BUDGET`). */
export function overBudget(node: unknown, budget: { bytes: number; nodes: number } = VIEW_BUDGET): boolean {
  const cost = treeCost(node, budget)
  return cost.bytes > budget.bytes || cost.nodes > budget.nodes
}

/**
 * How long one view may take to draw. Orca pings a panel every 10 s and suspends it when the answer
 * takes more than 5 s; the answer waits for whatever the panel is doing, a draw included. An
 * ordinary view draws in tens of milliseconds, so a view past this is drawing something that grows
 * with its data: it is not drawn again until it is reset, so a slow draw never repeats on every
 * change and, under a loaded machine, adds up to a suspension.
 */
export const SLOW_VIEW_MS = 1500

/** The view whose last draw took longer than `SLOW_VIEW_MS`, until its reset or *Try again*. */
const slowView = atom<string | null>(null)

/** Records, after this draw, that a view drew too slowly; atoms cannot change while drawing. */
function noteSlowRender(view: string | null): void {
  void Promise.resolve().then(() => {
    if (read(slowView) !== view) set(slowView, view)
  })
}

/** Records, after this draw, which view's render threw last; atoms cannot change while drawing. */
function noteFailedRender(view: string | null): void {
  void Promise.resolve().then(() => {
    if (read(failedView) !== view) set(failedView, view)
  })
}

/**
 * A piece's view: its body; a loading placeholder until the piece has its first answer (`render`
 * returns null); why it did not start; or, when its `render` throws, an error state with a retry,
 * so the bar and the status line stay and the person can go elsewhere.
 */
function PieceView({ section, failed, locale, now }: { section: PanelSection; failed: boolean; locale: string; now: () => number }) {
  if (failed) return <FailedSection section={section} locale={locale} />
  read(attempt)
  const reset = section.reset
  const retry = () => {
    reset?.()
    noteSlowRender(null)
    set(attempt, read(attempt) + 1)
  }
  if (read(slowView) === section.id) {
    // Drawing it again would take as long: it waits for the person to reset it or try again.
    return <ErrorState title={text('viewTooSlowTitle', { piece: section.title(locale) })} message={text(reset ? 'viewTooLargeResetBody' : 'viewFailedBody')} retryLabel={text(reset ? 'resetView' : 'tryAgain')} onRetry={retry} />
  }
  let body: OrcaNode
  const started = now()
  try {
    body = drawNow(section.render(locale))
    if (now() - started > SLOW_VIEW_MS) noteSlowRender(section.id)
  } catch {
    noteFailedRender(section.id)
    return (
      <ErrorState
        title={text('viewFailedTitle', { piece: section.title(locale) })}
        message={text('viewFailedBody')}
        retryLabel={text('tryAgain')}
        onRetry={() => set(attempt, read(attempt) + 1)}
      />
    )
  }
  if (overBudget(body)) {
    // Orca refuses a whole panel past its limits, and then every draw after it: a view that would
    // come near them draws this instead, so the bar, the status line and the other views stay. What
    // made it large is often kept (open folders, pages shown): resetting the view's own state lets
    // it draw again.
    noteFailedRender(section.id)
    const reset = section.reset
    return (
      <ErrorState
        title={text('viewTooLargeTitle', { piece: section.title(locale) })}
        message={text(reset ? 'viewTooLargeResetBody' : 'viewTooLargeBody')}
        retryLabel={text(reset ? 'resetView' : 'tryAgain')}
        onRetry={() => {
          reset?.()
          set(attempt, read(attempt) + 1)
        }}
      />
    )
  }
  if (read(failedView) === section.id) noteFailedRender(null)
  return body === null || body === undefined || body === false ? <Skeleton lines={3} label={text('viewLoading', { piece: section.title(locale) })} /> : body
}

/**
 * The bar: one button per view, the open one solid, wrapping onto a second line when the sidebar
 * is narrow (a tab strip would scroll the whole panel sideways). The setup view is the last.
 */
function Bar({ views, active, locale }: { views: readonly PanelSection[]; active: string; locale: string }) {
  const pick = (view: string) => () => set(lastView, view)
  return (
    <Row align="center" gap="xs" wrap>
      {views.map((section) => (
        <Button key={`bar-${section.id}`} size="sm" variant={section.id === active ? 'solid' : 'ghost'} icon={section.icon} onPress={pick(section.id)}>
          {section.title(locale)}
        </Button>
      ))}
      <Button key={`bar-${SETUP_VIEW}`} size="sm" variant={active === SETUP_VIEW ? 'solid' : 'ghost'} icon="settings" onPress={pick(SETUP_VIEW)}>
        {text('setup')}
      </Button>
    </Row>
  )
}

/**
 * The view to draw: the first piece's until one is picked; then the one picked while it still
 * exists, else the setup view.
 */
function activeView(views: readonly PanelSection[], stored: string | null): string {
  if (stored === null) return views[0]?.id ?? SETUP_VIEW
  if (stored === SETUP_VIEW || views.some((section) => section.id === stored)) return stored
  return SETUP_VIEW
}

/**
 * The panel over a list of sections: `setup` and the component Orca mounts. The plugin's panel is
 * `createPanel(SECTIONS)`; tests build one over sections of their own.
 */
export function createPanel(sections: readonly PanelSection[], options: { now?: () => number } = {}): { setup(ctx: PanelContext): void; Panel(): OrcaNode } {
  const now = options.now ?? (() => performance.now())
  const views = sections.filter((section) => section.delivered && section.hasView)
  return {
    setup(ctx) {
      ctx.subscriptions.push(plugin.on('core.changed', () => void load()))
      // A view whose header has a refresh reads the setup again with it (`refreshSetup()`).
      ctx.subscriptions.push({ dispose: readSetupWith(() => void load({ recheck: true })) })
      const failed: PieceId[] = []
      for (const section of sections) {
        // A section that fails to start must not take the panel, or the other sections, with it.
        try {
          const cleanup = section.setup?.(ctx)
          if (typeof cleanup === 'function') ctx.subscriptions.push({ dispose: cleanup })
        } catch {
          failed.push(section.id)
        }
      }
      set(broken, failed)
      // The view whose render threw on the last open is not opened again: the setup view is.
      const lastFailed = read(failedView)
      if (lastFailed !== null) {
        if (read(lastView) === lastFailed) set(lastView, SETUP_VIEW)
        set(failedView, null)
      }
      void load()
    },
    Panel() {
      const current = read(status)
      const busy = read(loading)
      const failure = read(problem)
      const failed = read(broken)
      const locale = env.locale

      // No piece to show: the setup view alone, with no bar that would offer one choice.
      if (views.length === 0) {
        return (
          <Box key={viewBoxKey(SETUP_VIEW)}>
            <SetupView sections={sections} failed={failed} locale={locale} busy={busy} />
          </Box>
        )
      }

      const active = activeView(views, read(lastView))
      const attention = attentionOf(current, failure, failed.length)
      const open = views.find((section) => section.id === active)
      return (
        <Stack gap="sm">
          <Bar key={BAR_KEY} views={views} active={active} locale={locale} />
          <Separator />
          <StatusLine current={current} failure={failure} busy={busy} attention={attention} onAttention={open ? () => set(lastView, SETUP_VIEW) : undefined} refresh={open !== undefined && !open.refreshes} />
          <Box key={viewBoxKey(active)} paddingY="xs">
            {open ? (
              <PieceView section={open} failed={failed.includes(open.id)} locale={locale} now={now} />
            ) : (
              <SetupView sections={sections} failed={failed} locale={locale} busy={busy} />
            )}
          </Box>
        </Stack>
      )
    }
  }
}

const panel = createPanel(SECTIONS)

export const setup = panel.setup
export default panel.Panel
