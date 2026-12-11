// The sandbox piece's view, listed in src/panel/sections.ts: a header with the refresh (the view's
// one: it reads the sandbox's state and the setup, and the status line leaves its own out); the
// sandbox's state with start and stop beside it; then the workspaces of the projects with a
// configuration file: the one that uploads first, with its code version, its upload state and its
// actions, then the others, each with an action to make it the one that uploads; then the versions
// left behind and those that cannot be deleted. Built only from the blocks of src/panel/ui.tsx and
// Orca's components. It shows workspace names, branches and code versions, never a host, a path or
// anything b2c printed: failures arrive as codes and are worded here.
import { atom, Button, Code, read, RelativeTime, set, Stack, Text, type OrcaNode, type PanelContext } from 'orca'
import { t } from '../../core/i18n'
import type { PanelSection } from '../../core/piece'
import { plugin } from '../../panel/bridge'
import { openSetup, refreshSetup } from '../../panel/navigation'
import {
  Actions,
  Control,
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
  type IconAction,
  type NoticeAction,
  type StateTone
} from '../../panel/ui'
import { messages, wordSandboxError, type SandboxMessageKey } from './i18n'
import type { SandboxAction, SandboxStatus, SandboxWorkspace, UploadState } from './protocol'

const status = atom<SandboxStatus | null>(null)
/** Why the first state could not be read: an error code. */
const loadError = atom<string | null>(null)
/** The request in flight, so its buttons wait. */
const pending = atom<string | null>(null)
/** The last action refused, with why (an error code), until the next action or a dismissal. */
const refused = atom<{ name: ActionName; code: string; workspaceId?: string } | null>(null)
/** The workspace whose *Use* was pressed, waiting for the confirming *Deploy and upload*. */
const chosen = atom<string | null>(null)
/** The left-behind version whose delete was pressed, waiting for the confirming *Delete version*. */
const chosenLeftover = atom<string | null>(null)
/** The version that cannot be deleted whose forget was pressed, waiting for the confirming *Forget version*. */
const chosenStuck = atom<string | null>(null)
/** How many workspaces are drawn: a long list is paged. */
const shownWorkspaces = atom(PAGE_SIZE)
/** The sections folded away, by name; kept, so a scenario can fold one. */
const folded: FoldedSections = atom<Readonly<Record<string, boolean>>>('sandboxFolded', {}, { persist: 'plugin' })
/** The last state as JSON, so a post that changes nothing draws nothing. */
let lastJson = ''

/** Keeps a new state, unless it is the one already drawn. */
function keepStatus(next: SandboxStatus): void {
  const json = JSON.stringify(next)
  if (json === lastJson) return
  lastJson = json
  set(status, next)
}

type ActionRequest = 'sandbox.refresh' | 'sandbox.release' | 'sandbox.deploy' | 'sandbox.reload' | 'sandbox.start' | 'sandbox.stop'
type ActionName = ActionRequest | 'sandbox.pick' | 'sandbox.forget' | 'sandbox.dropDelete'

/** Refusals whose fix is in the setup view: their notice leads there. */
const SETUP_CODES: ReadonlySet<string> = new Set(['sandbox_not_ready', 'config_missing', 'config_invalid', 'credentials_missing', 'role_not_configured', 'value_invalid', 'auth_method_invalid', 'b2c_not_found'])
/** Refusals that trying again cannot change: their notice is only dismissed. */
const FINAL_CODES: ReadonlySet<string> = new Set([
  'workspace_uploads',
  'workspace_listed',
  'workspace_hidden',
  'workspace_remote',
  'workspace_unknown',
  'sandbox_already_started',
  'sandbox_already_stopped',
  'no_owner',
  'superseded',
  'disposed',
  'upload_deploying'
])

function codeOf(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : 'action_failed'
}

async function load(): Promise<void> {
  try {
    keepStatus(await plugin.request('sandbox.status', {}))
    set(loadError, null)
  } catch (error) {
    set(loadError, codeOf(error))
  }
}

/**
 * The header's refresh, the view's one: the sandbox's state read again (`sandbox list`), and the
 * setup with it (the environments, b2c's version), as the status line's refresh would.
 */
function refreshBoth(): void {
  refreshSetup()
  void act('sandbox.refresh')
}

/** `workspaceId` names the workspace of a pick or a forget, and the code version of a dropDelete. */
async function act(name: ActionName, workspaceId?: string): Promise<void> {
  set(pending, name)
  set(refused, null)
  try {
    const next =
      name === 'sandbox.pick' || name === 'sandbox.forget'
        ? await plugin.request(name, { workspaceId: workspaceId ?? '' }, { timeoutMs: 90_000 })
        : name === 'sandbox.dropDelete'
          ? await plugin.request(name, { codeVersion: workspaceId ?? '' }, { timeoutMs: 90_000 })
          : await plugin.request(name, {}, { timeoutMs: 90_000 })
    keepStatus(next)
    if (name === 'sandbox.pick') set(chosen, null)
    if (name === 'sandbox.forget') set(chosenLeftover, null)
    if (name === 'sandbox.dropDelete') set(chosenStuck, null)
  } catch (error) {
    set(refused, { name, code: codeOf(error), workspaceId })
  } finally {
    set(pending, null)
  }
}

const SANDBOX_STATES: Record<SandboxStatus['sandbox']['state'], { key: SandboxMessageKey; tone: StateTone }> = {
  started: { key: 'stateStarted', tone: 'ok' },
  stopped: { key: 'stateStopped', tone: 'off' },
  busy: { key: 'stateBusy', tone: 'busy' },
  unknown: { key: 'stateUnknown', tone: 'attention' }
}

/** What the upload is doing, in a pill beside the owner's name. */
const UPLOAD_STATES: Record<UploadState, { key: SandboxMessageKey; tone: StateTone }> = {
  none: { key: 'uploadNone', tone: 'off' },
  deploying: { key: 'uploadDeploying', tone: 'busy' },
  watching: { key: 'uploadWatching', tone: 'ok' },
  uploading: { key: 'uploadUploading', tone: 'busy' },
  failed: { key: 'uploadFailed', tone: 'failed' }
}

/** The upload's state: a failure that needs a deploy, or a lost workspace, in its own words. */
function uploadShown(current: SandboxStatus): { key: SandboxMessageKey; tone: StateTone } {
  const { state, reason } = current.upload
  if (state === 'failed' && (reason === 'deploy_needed' || reason === 'sandbox_changed')) return { key: 'uploadDeployNeeded', tone: 'attention' }
  if (state === 'failed' && (reason === 'workspace_not_found' || reason === 'workspace_list_unavailable')) return { key: 'uploadNotFound', tone: 'attention' }
  return UPLOAD_STATES[state]
}

/** The refused action, its notice: what failed, why, and the one button that helps. */
function Refusal({ refusal, locale }: { refusal: { name: ActionName; code: string; workspaceId?: string }; locale: string }) {
  const w = (key: SandboxMessageKey) => t(messages, locale, key)
  const action: NoticeAction = SETUP_CODES.has(refusal.code)
    ? { label: w('openSetup'), icon: 'settings', onPress: openSetup }
    : FINAL_CODES.has(refusal.code)
      ? { label: w('dismiss'), icon: 'close', onPress: () => set(refused, null) }
      : { label: w('retry'), icon: 'refresh', onPress: () => void act(refusal.name, refusal.workspaceId) }
  return <Notice tone="failed" title={w(`refused.${refusal.name}`)} detail={wordSandboxError(locale, refusal.code)} action={action} />
}

/** The sandbox's state, when it was last read, and start or stop beside it. */
function InstancePart({ current, locale, ready, busy }: { current: SandboxStatus; locale: string; ready: boolean; busy: boolean }) {
  const w = (key: SandboxMessageKey) => t(messages, locale, key)
  const { state, following, reason, checkedAt } = current.sandbox
  const shown = following === 'start' ? { key: 'stateStarting' as const, tone: 'busy' as const } : following === 'stop' ? { key: 'stateStopping' as const, tone: 'busy' as const } : SANDBOX_STATES[state]
  const settled = ready && !following
  return (
    <Section title={w('groupSandbox')} {...folding(folded, 'instance')}>
      <Control label={w('stateLabel')} beside>
        <StateBadge tone={shown.tone}>{w(shown.key)}</StateBadge>
      </Control>
      {checkedAt ? (
        <Control label={w('checkedLabel')} beside>
          <Text truncate>
            <RelativeTime at={checkedAt} format="short" />
          </Text>
        </Control>
      ) : null}
      {state === 'unknown' && reason && ready ? (
        <NoticeLine tone="attention" text={wordSandboxError(locale, reason)} action={{ label: w('retry'), icon: 'refresh', disabled: busy, onPress: () => void act('sandbox.refresh') }} />
      ) : null}
      {settled && state === 'stopped' ? (
        <Actions>
          <Button size="xs" variant="solid" icon="play" disabled={busy} onPress={() => void act('sandbox.start')}>
            {w('start')}
          </Button>
        </Actions>
      ) : settled && state === 'started' ? (
        <Actions>
          <Button size="xs" variant="outline" icon="stop" disabled={busy} onPress={() => void act('sandbox.stop')}>
            {w('stop')}
          </Button>
        </Actions>
      ) : null}
    </Section>
  )
}

/** The owner's code version and when it last uploaded, or deployed, in one muted line. */
function ownerLine(current: SandboxStatus, locale: string): OrcaNode {
  const w = (key: SandboxMessageKey, vars?: Record<string, string | number>) => t(messages, locale, key, vars)
  const { codeVersion, lastUploadAt, lastDeployAt, files } = current.upload
  const at = lastUploadAt ?? lastDeployAt
  if (!codeVersion && !at) return undefined
  return (
    <Text size="sm" muted truncate>
      {codeVersion ? <Code>{codeVersion}</Code> : null}
      {codeVersion && at ? ' · ' : ''}
      {at ? (lastUploadAt ? w('lastUpload') : w('lastDeploy')) : ''}
      {at ? ' ' : ''}
      {at ? <RelativeTime at={at} format="short" /> : null}
      {at && files > 0 ? ` · ${w('files', { count: files })}` : ''}
    </Text>
  )
}

/** The workspace that uploads: its row with its state and its actions, then what went wrong. */
function Owner({ current, workspace, locale, ready, busy }: { current: SandboxStatus; workspace: SandboxWorkspace | null; locale: string; ready: boolean; busy: boolean }) {
  const w = (key: SandboxMessageKey) => t(messages, locale, key)
  const { upload } = current
  const shown = uploadShown(current)
  const deploying = upload.state === 'deploying'
  const failed = upload.state === 'failed'
  const lost = failed && (upload.reason === 'workspace_not_found' || upload.reason === 'workspace_list_unavailable')
  const needed = failed && (upload.reason === 'deploy_needed' || upload.reason === 'sandbox_changed')
  // Reloading activates the version: only one whose last full deploy ended, while it is watched.
  const reloadable = upload.deployed && (upload.state === 'watching' || upload.state === 'uploading')
  const deploy: NoticeAction = { label: w('deployAgain'), icon: 'upload', disabled: busy || !ready, onPress: () => void act('sandbox.deploy') }
  const actions: IconAction[] = []
  // A failure's notice holds the deploy, its one fix: the row does not offer it twice.
  if (!failed) actions.push({ icon: 'upload', label: w('deployAgain'), disabled: busy || deploying || !ready, onPress: () => void act('sandbox.deploy') })
  if (reloadable) actions.push({ icon: 'refresh', label: upload.reloading ? w('reloading') : w('reload'), disabled: busy || upload.reloading || !ready, onPress: () => void act('sandbox.reload') })
  // A lost workspace's notice holds the release.
  if (!lost) actions.push({ icon: 'stop', label: w('release'), disabled: busy, onPress: () => void act('sandbox.release') })
  return (
    <Stack gap="xs">
      <RichRow title={upload.workspaceName ?? workspace?.name ?? ''} subtitle={ownerLine(current, locale)} pills={[{ label: w(shown.key), tone: shown.tone }]} actions={actions} current />
      {lost ? (
        <Notice tone="attention" title={w('uploadNotFound')} detail={wordSandboxError(locale, upload.reason ?? 'action_failed')} action={{ label: w('release'), icon: 'stop', disabled: busy, onPress: () => void act('sandbox.release') }} />
      ) : needed ? (
        <Notice tone="attention" title={w('uploadDeployNeeded')} detail={wordSandboxError(locale, upload.reason ?? 'deploy_needed')} action={deploy} />
      ) : failed ? (
        <Notice tone="failed" title={w('failedTitle')} detail={wordSandboxError(locale, upload.reason ?? 'action_failed')} action={deploy} />
      ) : null}
      {upload.restored && (upload.state === 'watching' || upload.state === 'uploading') ? <NoticeLine tone="attention" text={w('restoredHint')} /> : null}
    </Stack>
  )
}

/**
 * Any other workspace: its name, its branch, and an action to make it the one that uploads, which
 * asks once more, beside it, before it deploys. A workspace on another machine is listed, never
 * picked.
 */
function OtherRow({ workspace, locale, ready, busy }: { workspace: SandboxWorkspace; locale: string; ready: boolean; busy: boolean }) {
  const w = (key: SandboxMessageKey, vars?: Record<string, string | number>) => t(messages, locale, key, vars)
  const branch = workspace.branch ?? undefined
  if (!workspace.local) return <RichRow title={workspace.name} subtitle={branch} pills={[{ label: w('noteRemote'), tone: 'off' }]} />
  const confirming = read(chosen) === workspace.id
  const row = <RichRow title={workspace.name} subtitle={branch} current={confirming} actions={confirming ? [] : [{ icon: 'upload', label: w('useTooltip', { name: workspace.name }), disabled: busy || !ready, onPress: () => set(chosen, workspace.id) }]} />
  if (!confirming) return row
  return (
    <Stack gap="xs">
      {row}
      <Actions>
        <Button size="xs" variant="solid" icon="upload" disabled={busy || !ready} onPress={() => void act('sandbox.pick', workspace.id)}>
          {w('uploadFromThis')}
        </Button>
        <Button size="xs" variant="ghost" icon="close" onPress={() => set(chosen, null)}>
          {w('cancel')}
        </Button>
      </Actions>
    </Stack>
  )
}

/** The project in use first, then local ones before those on another machine; by name within each. */
function ordered(list: readonly SandboxWorkspace[]): SandboxWorkspace[] {
  return [...list].sort((a, b) => Number(!a.inProject) - Number(!b.inProject) || Number(!a.local) - Number(!b.local) || a.name.localeCompare(b.name))
}

/** The workspaces of the projects with a configuration file, the owner first. */
function WorkspacesPart({ current, locale, ready, busy }: { current: SandboxStatus; locale: string; ready: boolean; busy: boolean }) {
  const w = (key: SandboxMessageKey, vars?: Record<string, string | number>) => t(messages, locale, key, vars)
  const ownerId = current.upload.workspaceId
  const owner = ownerId ? (current.workspaces.find((workspace) => workspace.id === ownerId) ?? null) : null
  const others = ordered(current.workspaces.filter((workspace) => workspace.id !== ownerId && workspace.configured))
  const shown = read(shownWorkspaces)
  const count = others.length + (ownerId ? 1 : 0)
  return (
    <Section title={w('groupWorkspaces')} count={count} {...folding(folded, 'workspaces')}>
      {ownerId ? <Owner current={current} workspace={owner} locale={locale} ready={ready} busy={busy} /> : others.length > 0 ? <NoticeLine tone="off" text={w('noOwner')} /> : null}
      {count === 0 ? (
        <Empty title={w('noWorkspacesTitle')} guidance={w(current.workspaces.length === 0 ? 'noWorkspacesGuidance' : 'noConfiguredGuidance')} icon="folder" />
      ) : (
        others.slice(0, shown).map((workspace) => <OtherRow key={workspace.id} workspace={workspace} locale={locale} ready={ready} busy={busy} />)
      )}
      <ShowMore
        shown={shown}
        total={others.length}
        label={(left) => w('showMore', { count: left })}
        capped={(left) => w('notShown', { count: left })}
        onPress={() => set(shownWorkspaces, shown + PAGE_SIZE)}
      />
      {current.pendingDeletes > 0 ? <NoticeLine tone="off" text={w('pendingDeletes', { count: current.pendingDeletes })} /> : null}
    </Section>
  )
}

/** The confirming button of a choice made by a row's action, and its *Cancel*. */
function Confirm({ label, icon, disabled, onConfirm, onCancel, locale }: { label: string; icon: 'delete' | 'remove'; disabled: boolean; onConfirm: () => void; onCancel: () => void; locale: string }) {
  return (
    <Actions>
      <Button size="xs" variant="solid" icon={icon} disabled={disabled} onPress={onConfirm}>
        {label}
      </Button>
      <Button size="xs" variant="ghost" icon="close" onPress={onCancel}>
        {t(messages, locale, 'cancel')}
      </Button>
    </Actions>
  )
}

/** The line under a list of `MAX_ROWS` that says how many more were not drawn. */
function NotShown({ total, locale }: { total: number; locale: string }) {
  if (total <= MAX_ROWS) return null
  return (
    <Text size="sm" muted>
      {t(messages, locale, 'notShown', { count: total - MAX_ROWS })}
    </Text>
  )
}

/**
 * Versions of workspaces no longer listed: deleted only by its row's delete, a named icon at the
 * row's end, then the confirming button under the list. One whose project is hidden from the
 * sidebar (or may be) has no delete, its pill saying why: the list may leave its workspace out.
 * Nothing leads a row, so every name starts at one place.
 */
function LeftoversPart({ current, locale, ready, busy }: { current: SandboxStatus; locale: string; ready: boolean; busy: boolean }) {
  const w = (key: SandboxMessageKey, vars?: Record<string, string | number>) => t(messages, locale, key, vars)
  if (current.leftovers.length === 0) return null
  const picked = read(chosenLeftover)
  const chosenRow = current.leftovers.find((leftover) => leftover.workspaceId === picked && leftover.checkable) ?? null
  return (
    <Section title={w('groupLeftovers')} count={current.leftovers.length} {...folding(folded, 'leftovers')}>
      <PlainList label={w('groupLeftovers')}>
        {current.leftovers.slice(0, MAX_ROWS).map((leftover) =>
          leftover.checkable ? (
            <PlainRow
              key={leftover.workspaceId}
              title={leftover.codeVersion}
              pills={[{ label: w('noteNotListed'), tone: picked === leftover.workspaceId ? 'attention' : 'off' }]}
              current={picked === leftover.workspaceId}
              action={{ icon: 'delete', label: w('deleteTooltip', { name: leftover.codeVersion }), disabled: busy || !ready, onPress: () => set(chosenLeftover, leftover.workspaceId) }}
            />
          ) : (
            <PlainRow key={leftover.workspaceId} title={leftover.codeVersion} pills={[{ label: w('noteHiddenProject'), tone: 'off' }]} />
          )
        )}
      </PlainList>
      <NotShown total={current.leftovers.length} locale={locale} />
      {chosenRow ? (
        <Confirm label={w('deleteVersion')} icon="delete" disabled={busy || !ready} onConfirm={() => void act('sandbox.forget', chosenRow.workspaceId)} onCancel={() => set(chosenLeftover, null)} locale={locale} />
      ) : null}
    </Section>
  )
}

/**
 * Queued versions whose workspace's dw.json is gone, or names another sandbox: never deleted with
 * another file, so a person may only forget one, by its row's forget, a named icon at the row's end
 * as a left-behind version's delete, and then the confirming button. It may stay on its sandbox, so
 * its icon is a minus (`remove`), taking it off the list: never the bin of a delete, nor the cross
 * that cancels or dismisses. Nothing leads a row, as in *Left behind*.
 */
function StuckPart({ current, locale, busy }: { current: SandboxStatus; locale: string; busy: boolean }) {
  const w = (key: SandboxMessageKey, vars?: Record<string, string | number>) => t(messages, locale, key, vars)
  const stuck = current.stuckDeletes ?? []
  if (stuck.length === 0) return null
  const picked = read(chosenStuck)
  const chosenVersion = stuck.includes(picked ?? '') ? picked : null
  return (
    <Section title={w('groupStuck')} count={stuck.length} {...folding(folded, 'stuck')}>
      <PlainList label={w('groupStuck')}>
        {stuck.slice(0, MAX_ROWS).map((version) => (
          <PlainRow
            key={version}
            title={version}
            pills={[{ label: w('noteConfigGone'), tone: 'attention' }]}
            current={picked === version}
            action={{ icon: 'remove', label: w('forgetTooltip', { name: version }), disabled: busy, onPress: () => set(chosenStuck, version) }}
          />
        ))}
      </PlainList>
      <NotShown total={stuck.length} locale={locale} />
      {chosenVersion !== null ? (
        <Confirm label={w('forgetVersion')} icon="remove" disabled={busy} onConfirm={() => void act('sandbox.dropDelete', chosenVersion)} onCancel={() => set(chosenStuck, null)} locale={locale} />
      ) : (
        <Text size="sm" muted>
          {w('stuckGuidance')}
        </Text>
      )}
    </Section>
  )
}

/** What helps after a side action failed on its own: trying it again, or a deploy for a lost change. */
function problemFix(action: SandboxAction, locale: string, busy: boolean): NoticeAction | undefined {
  const w = (key: SandboxMessageKey) => t(messages, locale, key)
  const again: Partial<Record<SandboxAction, ActionRequest>> = { start: 'sandbox.start', stop: 'sandbox.stop', reload: 'sandbox.reload', upload: 'sandbox.deploy', deploy: 'sandbox.deploy' }
  const request = again[action]
  if (!request) return undefined
  return { label: request === 'sandbox.deploy' ? w('deployAgain') : w('retry'), icon: request === 'sandbox.deploy' ? 'upload' : 'refresh', disabled: busy, onPress: () => void act(request) }
}

/** The view, or null until the first state arrives. */
export function renderSandbox(locale: string): OrcaNode {
  const w = (key: SandboxMessageKey) => t(messages, locale, key)
  const current = read(status)
  const failure = read(loadError)
  if (!current) {
    return failure ? <ErrorState title={w('loadFailedTitle')} message={wordSandboxError(locale, failure)} retryLabel={w('retry')} onRetry={() => void load()} /> : null
  }
  const ready = current.config === 'ok' && current.role === 'ready'
  const busy = read(pending) !== null
  const refusal = read(refused)
  const problem = current.problem
  return (
    <Stack gap={VIEW_GAP}>
      <ViewHeader title={w('title')} actions={[{ icon: 'refresh', label: w('refresh'), disabled: busy, onPress: refreshBoth }]} />
      {refusal ? <Refusal refusal={refusal} locale={locale} /> : null}
      {!ready ? <NoticeLine tone="attention" text={w('notReady')} action={{ label: w('openSetup'), icon: 'settings', onPress: openSetup }} /> : null}
      {ready && problem && problem.action !== 'status' ? (
        <Notice tone="attention" title={w(`problem.${problem.action}`)} detail={wordSandboxError(locale, problem.code)} action={problemFix(problem.action, locale, busy)} />
      ) : null}
      <InstancePart current={current} locale={locale} ready={ready} busy={busy} />
      <WorkspacesPart current={current} locale={locale} ready={ready} busy={busy} />
      <LeftoversPart current={current} locale={locale} ready={ready} busy={busy} />
      <StuckPart current={current} locale={locale} busy={busy} />
    </Stack>
  )
}

export const section: PanelSection = {
  id: 'sandbox',
  icon: 'cloud',
  title: (locale) => t(messages, locale, 'title'),
  delivered: true,
  hasView: true,
  refreshes: true,
  setup(ctx: PanelContext) {
    lastJson = ''
    ctx.subscriptions.push(plugin.on('sandbox.changed', (next) => keepStatus(next)))
    void load()
  },
  render: renderSandbox,
  reset: resetSandboxView
}

/** Closes what is open in the view: the pages of workspaces drawn and any choice waiting to be confirmed. */
export function resetSandboxView(): void {
  set(shownWorkspaces, PAGE_SIZE)
  set(chosen, null)
  set(chosenLeftover, null)
  set(chosenStuck, null)
}
