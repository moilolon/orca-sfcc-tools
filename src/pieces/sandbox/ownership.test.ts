// The ownership state machine with the runner faked: every transition, a failed deploy, picks
// that overlap a deploy, a restore or each other, deletion only on removal (deferred while
// active), restore after a worker restart (whole, short or failing list; interrupted deploy), and
// the code version kept across a rename.
import type { JsonValue } from 'orca'
import { assert, test } from 'orca/testing'
import { HOST_TIMEOUT_MS, isActiveRefusal, LIST_TIMEOUT_MS, Ownership, type Notice } from './ownership'
import type { SandboxAction } from './protocol'
import { activeRefusal, coded, FakeB2c, FakeTimers, FIX, fakeWorkspaces, memoryStorage, pieceStore, REMOTE, SANDBOX_HOST, settle, SHOP, type Listed } from './testing'

function setup(options: { listed?: Listed[]; storage?: ReturnType<typeof memoryStorage>; b2c?: FakeB2c; ticketKeys?: string[] } = {}) {
  const b2c = options.b2c ?? new FakeB2c()
  const storage = options.storage ?? memoryStorage()
  const host = fakeWorkspaces(options.listed, storage)
  const timers = new FakeTimers()
  const problems: { action: SandboxAction; code: string | null }[] = []
  const notices: Notice[] = []
  const ownership = new Ownership({
    b2c,
    store: pieceStore(storage),
    workspaces: host.workspaces,
    listing: host.listing,
    timers,
    naming: async () => ({ prefix: 'ws-', ticketKeys: options.ticketKeys ?? [] }),
    onChange: () => {},
    onProblem: (action, code) => void problems.push({ action, code }),
    onNotice: (notice) => void notices.push(notice),
    log: () => {}
  })
  return { b2c, storage, host, timers, problems, notices, ownership }
}

const stateOf = (ownership: Ownership) => ownership.snapshot().state

/** The `code watch` processes still running. */
const alive = (b2c: FakeB2c) => b2c.watchers.filter((watcher) => !watcher.stopped)

/** Stores Shop as the owner, deployed and watched, as a first run of the worker leaves it. */
async function firstRun(storage: ReturnType<typeof memoryStorage>, finish = true) {
  const first = setup({ storage })
  if (!finish) first.b2c.hold.add('code deploy')
  await first.ownership.pick(SHOP.id)
  await settle()
  first.ownership.dispose()
  return first
}

test('none → deploying → watching: the whole workspace is deployed to its own version, activated, then watched', async () => {
  const { b2c, ownership, host, notices, timers } = setup()
  assert.equal(stateOf(ownership), 'none')
  b2c.hold.add('code deploy')
  await ownership.pick(SHOP.id)
  assert.equal(stateOf(ownership), 'deploying')
  await settle()
  assert.deepEqual(
    b2c.commands(),
    ['code list', 'code list', 'code deploy --code-version ws-shop --activate'],
    'a new name is checked against the sandbox first, then whether the version is active there'
  )
  assert.equal(b2c.runs.at(-1)?.options.role, 'sandbox')
  assert.equal(b2c.runs.at(-1)?.options.cwd, SHOP.path, 'b2c runs in the workspace, the path is never an argument')
  assert.deepEqual(await host.workspaces.upload(), { workspace: { ...SHOP }, codeVersion: 'ws-shop' }, 'other pieces see the upload')
  assert.equal(ownership.snapshot().deployed, false)

  b2c.release()
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  const watcher = b2c.watchers[0]
  assert.deepEqual(watcher.args, ['code', 'watch', '--code-version', 'ws-shop'])
  assert.equal(watcher.options.jsonl, true)
  assert.equal(watcher.options.cwd, SHOP.path)
  assert.equal(ownership.snapshot().lastDeployAt, timers.now())
  assert.equal(ownership.snapshot().deployed, true)
  assert.equal(ownership.snapshot().restored, false, 'a fresh deploy is not a restored watcher')
  assert.deepEqual(notices, [{ kind: 'deployed', workspace: 'Shop', codeVersion: 'ws-shop' }])
})

test('watching ⇄ uploading follows the watcher’s events; an upload error keeps it watching', async () => {
  const { b2c, ownership, problems } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  const watcher = b2c.watchers[0]
  watcher.emit({ level: 'info', event: 'change', path: 'x', msg: 'File event: change x' })
  assert.equal(stateOf(ownership), 'uploading')
  watcher.emit({ level: 'info', msg: '[UPLOAD] 2 file(s)' })
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(ownership.snapshot().files, 2)
  assert.ok(ownership.snapshot().lastUploadAt)
  watcher.emit({ level: 'info', event: 'unlink', path: 'y', msg: 'File event: unlink y' })
  watcher.emit({ level: 'info', msg: '[DELETE] 1 file(s)' })
  assert.equal(ownership.snapshot().files, 3)
  watcher.emit({ level: 'error', msg: 'Upload failed' })
  assert.equal(stateOf(ownership), 'watching')
  assert.deepEqual(problems.at(-1), { action: 'upload', code: 'upload_failed' })
})

test('deploying → failed when the deploy fails; deploying again recovers', async () => {
  const { b2c, ownership, notices } = setup()
  b2c.fail.set('code deploy', 'b2c_failed')
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(stateOf(ownership), 'failed')
  assert.equal(ownership.snapshot().reason, 'b2c_failed')
  assert.equal(ownership.snapshot().deployed, false)
  assert.equal(b2c.watchers.length, 0, 'nothing is watched after a failed deploy')
  assert.deepEqual(notices, [{ kind: 'deployFailed', workspace: 'Shop', code: 'b2c_failed' }])
  b2c.fail.clear()
  await ownership.redeploy()
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(ownership.current()?.codeVersion, 'ws-shop')
})

test('watching → failed when the watcher ends by itself, with why', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.watchers[0].exit(1)
  await settle()
  assert.equal(stateOf(ownership), 'failed')
  assert.equal(ownership.snapshot().reason, 'watch_ended')

  await ownership.redeploy()
  await settle()
  b2c.watchers[1].exit(1, 'b2c_not_found')
  await settle()
  assert.equal(ownership.snapshot().reason, 'b2c_not_found')
})

test('a pick while another deploy runs abandons it: its late end starts no watcher', async () => {
  const { b2c, ownership } = setup()
  b2c.hold.add('code deploy')
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.pick(FIX.id)
  await settle()
  assert.equal(b2c.held.length, 2)
  assert.equal(b2c.held[0].options.signal?.aborted, true, 'the first deploy is cancelled')
  assert.equal(stateOf(ownership), 'deploying')
  assert.equal(ownership.current()?.workspaceId, FIX.id)
  b2c.release(1)
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(b2c.watchers.length, 1)
  assert.deepEqual(b2c.watchers[0].args, ['code', 'watch', '--code-version', 'ws-checkout-fix'])
  assert.equal(b2c.watchers[0].options.cwd, FIX.path)
})

test('two picks at once both keep their version name, and one watcher runs', async () => {
  const { b2c, ownership } = setup()
  await Promise.all([ownership.pick(SHOP.id), ownership.pick(FIX.id)])
  await settle()
  assert.equal(ownership.versionOf(SHOP.id), 'ws-shop', 'the first pick’s name is not lost')
  assert.equal(ownership.versionOf(FIX.id), 'ws-checkout-fix')
  assert.equal(ownership.current()?.workspaceId, FIX.id, 'the last pick wins')
  assert.equal(alive(b2c).length, 1)
  assert.equal(ownership.watching(), 1)

  // Two workspaces whose names give one slug never share a version, even picked together.
  const twins = setup({ listed: [SHOP, { ...FIX, name: 'shop' }] })
  await Promise.all([twins.ownership.pick(SHOP.id), twins.ownership.pick(FIX.id)])
  await settle()
  assert.equal(twins.ownership.versionOf(SHOP.id), 'ws-shop')
  assert.equal(twins.ownership.versionOf(FIX.id), 'ws-shop-2')
})

test('a new name never takes a version that is already on the sandbox', async () => {
  const b2c = new FakeB2c()
  b2c.codeVersions = [{ id: 'ws-shop', active: true }]
  const { ownership } = setup({ b2c })
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(ownership.versionOf(SHOP.id), 'ws-shop-2')
  assert.ok(b2c.codeVersions.some((v) => v.id === 'ws-shop'), 'the existing one is left alone')

  const refused = setup()
  refused.b2c.fail.set('code list', 'b2c_failed')
  await assert.rejects(refused.ownership.pick(SHOP.id), coded('b2c_failed'))
  assert.equal(refused.ownership.current(), null, 'no name without the sandbox’s list')
  assert.equal(await refused.host.workspaces.upload(), null)
})

test('picking another workspace stops the first one’s watcher and activates the second one’s version', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  const first = b2c.watchers[0]
  await ownership.pick(FIX.id)
  assert.ok(first.stopped, 'the previous owner stops uploading at once')
  await settle()
  assert.equal(alive(b2c).length, 1)
  assert.deepEqual(
    b2c.codeVersions.filter((v) => v.active).map((v) => v.id),
    ['ws-checkout-fix']
  )
  assert.equal((await host.workspaces.upload())?.codeVersion, 'ws-checkout-fix')
  // A late event of the stopped watcher changes nothing.
  first.emit({ level: 'info', event: 'change', path: 'x' })
  assert.equal(stateOf(ownership), 'watching')
})

test('releasing stops the watcher and leaves the version active', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  const before = b2c.commands().length
  await ownership.release()
  assert.equal(stateOf(ownership), 'none')
  assert.ok(b2c.watchers[0].stopped)
  assert.equal(b2c.commands().length, before, 'nothing is activated or deleted')
  assert.ok(b2c.codeVersions.find((v) => v.id === 'ws-shop')?.active)
  assert.equal(await host.workspaces.upload(), null)
  assert.equal(await host.workspaces.uploading(), null)
  await ownership.release()
  assert.equal(stateOf(ownership), 'none', 'releasing twice is harmless')
})

test('releasing during a deploy abandons it', async () => {
  const { b2c, ownership } = setup()
  b2c.hold.add('code deploy')
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.release()
  assert.equal(b2c.held[0].options.signal?.aborted, true)
  await settle()
  assert.equal(stateOf(ownership), 'none')
  assert.equal(b2c.watchers.length, 0)
})

test('the name is derived once and kept: a renamed workspace keeps its version', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.pick(FIX.id)
  await settle()
  host.state.listed = host.state.listed.map((w) => (w.id === SHOP.id ? { ...w, name: 'Shop renamed' } : w))
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(ownership.current()?.codeVersion, 'ws-shop')
  assert.equal(ownership.versionOf(SHOP.id), 'ws-shop')
  assert.deepEqual(
    b2c.commands().filter((c) => c.startsWith('code deploy')),
    ['code deploy --code-version ws-shop --activate', 'code deploy --code-version ws-checkout-fix --activate', 'code deploy --code-version ws-shop --activate']
  )
})

test('a workspace on another host, or no longer listed, is refused with nothing changed', async () => {
  const { b2c, ownership } = setup()
  await assert.rejects(ownership.pick(REMOTE.id), coded('workspace_remote'))
  await assert.rejects(ownership.pick('w-gone'), coded('workspace_unknown'))
  assert.equal(stateOf(ownership), 'none')
  assert.deepEqual(b2c.commands(), [])
})

test('a pick refused because the sandbox is not ready keeps the previous owner uploading', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.state = { config: 'ok', instances: { sandbox: 'incomplete', development: 'absent', staging: 'absent', production: 'absent' } }
  await assert.rejects(ownership.pick(FIX.id), coded('sandbox_not_ready'))
  assert.equal(ownership.current()?.workspaceId, SHOP.id)
  assert.equal(stateOf(ownership), 'watching')
  assert.ok(!b2c.watchers[0].stopped)
  assert.deepEqual(await host.workspaces.upload(), { workspace: { ...SHOP }, codeVersion: 'ws-shop' })
  b2c.state = { config: 'missing', instances: { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' } }
  await assert.rejects(ownership.pick(FIX.id), coded('config_missing'))
})

test('removing a workspace that does not upload deletes its version', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.removed(FIX.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-checkout-fix --force'))
  assert.equal(ownership.pendingCount(), 0)
  assert.equal(ownership.versionOf(FIX.id), null)
  assert.equal(ownership.current()?.workspaceId, SHOP.id, 'the owner is untouched')
})

test('removing the owner clears ownership; its active version is deleted after the next activation', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.removed(SHOP.id)
  await settle()
  assert.equal(stateOf(ownership), 'none')
  assert.ok(b2c.watchers[0].stopped)
  assert.equal(await host.workspaces.upload(), null)
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete')), 'the active version is not deleted')
  assert.equal(ownership.pendingCount(), 1)

  await ownership.pick(FIX.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-shop --force'), 'deleted once another version is active')
  assert.equal(ownership.pendingCount(), 0)
  assert.deepEqual(
    b2c.codeVersions.map((v) => v.id),
    ['ws-checkout-fix']
  )
})

test('removing a workspace with no version deletes nothing', async () => {
  const { b2c, ownership } = setup()
  await ownership.removed('w-unknown')
  await settle()
  assert.equal(ownership.pendingCount(), 0)
  assert.deepEqual(b2c.commands(), [])
})

test('a failed delete keeps the version queued and says so', async () => {
  const { b2c, ownership, problems } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.fail.set('code delete', 'b2c_failed')
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 1)
  assert.deepEqual(problems.at(-1), { action: 'delete', code: 'b2c_failed' })
  b2c.fail.clear()
  await ownership.reload()
  await settle()
  assert.equal(ownership.pendingCount(), 0)
  assert.deepEqual(problems.at(-1), { action: 'delete', code: null })
})

test('a delete that times out while Salesforce goes on deleting counts as done; one still listed is retried', async () => {
  const { b2c, ownership, problems } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  // The server renames the version it deletes, and the delete answers a timeout.
  b2c.fail.set('code delete', 'b2c_timeout')
  b2c.sideEffects.set('code delete', (args) => {
    b2c.codeVersions = b2c.codeVersions.map((v) => (v.id === args[2] ? { ...v, id: `.deleted_1_${v.id}` } : v))
  })
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 0, 'renamed: deleted')
  assert.deepEqual(problems.at(-1), { action: 'delete', code: null }, 'not shown as a failure')
  assert.equal(b2c.commands().filter((c) => c === 'code delete ws-checkout-fix --force').length, 1)
  assert.equal(b2c.commands().at(-1), 'code list', 'the list was read again after the failure')

  // A renamed version is never a workspace's and never deleted again, even when queued.
  assert.equal(ownership.versionOf(FIX.id), null)
  assert.ok(!Object.values(ownership.storedVersions()).some((v) => v.startsWith('.deleted_')))
  await ownership.reload()
  await settle()
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete .deleted_')))

  // Gone altogether after the timeout: deleted too.
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.sideEffects.set('code delete', (args) => {
    b2c.codeVersions = b2c.codeVersions.filter((v) => v.id !== args[2])
  })
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 0, 'gone: deleted')
  assert.deepEqual(problems.at(-1), { action: 'delete', code: null })

  // Still listed under its own name: a real failure, retried at the next activation.
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.sideEffects.clear()
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 1, 'still there: kept')
  assert.deepEqual(problems.at(-1), { action: 'delete', code: 'b2c_timeout' })
  b2c.fail.clear()
  await ownership.reload()
  await settle()
  assert.equal(ownership.pendingCount(), 0, 'retried')
  assert.ok(!b2c.codeVersions.some((v) => v.id === 'ws-checkout-fix-2' || v.id === 'ws-checkout-fix'))
})

test('a version is deleted with its own workspace’s dw.json, taken when it is queued, whatever the focus does next', async () => {
  const { b2c, ownership, host } = setup()
  b2c.files = { configRoot: () => host.workspaces.configRoot(), hosts: { [SHOP.path]: SANDBOX_HOST, [FIX.path]: SANDBOX_HOST } }
  host.state.focused = SHOP.id
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()

  // The delete times out and the version is still there: the list, the delete and the check all
  // name the fix's folder, though Shop uploads.
  b2c.fail.set('code delete', 'b2c_timeout')
  const before = b2c.runs.length
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 1)
  const deletion = b2c.runs.slice(before)
  assert.deepEqual(deletion.map((run) => run.args.join(' ')), ['code list', 'code delete ws-checkout-fix --force', 'code list'])
  assert.ok(deletion.every((run) => run.root === FIX.path), 'every call used the fix’s dw.json')

  // Nothing uploads now and the focus is on a workspace whose folder has no dw.json: the retry
  // still uses the fix's.
  await ownership.release()
  host.state.focused = REMOTE.id
  b2c.fail.clear()
  const retry = b2c.runs.length
  await ownership.deletePending()
  assert.equal(ownership.pendingCount(), 0)
  assert.ok(b2c.runs.slice(retry).every((run) => run.root === FIX.path))
  assert.ok(!b2c.codeVersions.some((v) => v.id === 'ws-checkout-fix'))
})

test('a removed worktree whose folder is gone, with another project focused, deletes nothing: its version waits to be forgotten', async () => {
  const OTHER: Listed = { id: 'w-other', kind: 'folder', name: 'Other project', path: 'C:/work/other-project', branch: null, hostId: 'local' }
  const { b2c, ownership, host, problems } = setup({ listed: [SHOP, FIX, OTHER] })
  // The other project's dw.json names another sandbox, which holds a version of the same name.
  const files = { [SHOP.path]: SANDBOX_HOST, [FIX.path]: SANDBOX_HOST, [OTHER.path]: 'sandbox-02.example.com' }
  b2c.files = {
    configRoot: () => host.workspaces.configRoot(),
    hosts: files,
    known: async () => host.state.listed.filter((w) => w.hostId === 'local').map((w) => w.path)
  }
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.release()
  host.state.focused = OTHER.id

  // The worktree is removed with its folder: Orca no longer lists it, and its dw.json is gone.
  host.state.listed = [SHOP, OTHER]
  delete files[FIX.path]
  const before = b2c.runs.length
  await ownership.removed(FIX.id)
  await settle()
  assert.deepEqual(b2c.runs.slice(before).map((run) => run.args.join(' ')), [], 'no list, no delete, with no other dw.json')
  assert.ok(b2c.codeVersions.some((v) => v.id === 'ws-checkout-fix'), 'the version stays where it is')
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])
  assert.equal(ownership.pendingCount(), 0, 'not counted as waiting for an activation')
  assert.notEqual(problems.at(-1)?.code, 'b2c_failed')

  // Another activation or a restart tries again, and still deletes nothing.
  await ownership.deletePending()
  assert.equal(b2c.runs.length, before)
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])

  // Only a person forgets it; any other version is refused.
  await assert.rejects(ownership.dropStuck('ws-shop'), coded('version_not_stuck'))
  await ownership.dropStuck('ws-checkout-fix')
  assert.deepEqual(ownership.stuckVersions(), [])
  assert.equal(b2c.runs.length, before, 'forgetting deletes nothing')
})

test('a worktree that read its main checkout’s dw.json is deleted with that file once its own folder is gone', async () => {
  const { b2c, ownership, host } = setup()
  // The fix is a worktree with no dw.json of its own: its main checkout (Shop) holds it.
  const files: Record<string, string> = { [SHOP.path]: SANDBOX_HOST }
  b2c.files = {
    configRoot: () => host.workspaces.configRoot(),
    hosts: files,
    mains: { [FIX.path]: SHOP.path },
    known: async () => host.state.listed.filter((w) => w.hostId === 'local').map((w) => w.path)
  }
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  host.state.listed = [SHOP, REMOTE]
  host.state.focused = REMOTE.id
  const before = b2c.runs.length
  await ownership.removed(FIX.id)
  await settle()
  assert.equal(ownership.pendingCount(), 0)
  assert.deepEqual(ownership.stuckVersions(), [])
  assert.ok(b2c.runs.slice(before).some((run) => run.args.join(' ') === 'code delete ws-checkout-fix --force'))
  assert.ok(b2c.runs.slice(before).every((run) => run.root === SHOP.path), 'the main checkout’s dw.json, kept when it was picked')
})

test('a version left by a workspace removed unheard is deleted only by hand, and only from a whole list', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  host.state.listed = [SHOP, REMOTE]
  await assert.rejects(ownership.forget(SHOP.id), coded('workspace_uploads'))
  host.state.truncated = true
  await assert.rejects(ownership.forget(FIX.id), coded('workspace_list_unavailable'))
  host.state.truncated = false
  host.state.listed = [SHOP, FIX]
  await assert.rejects(ownership.forget(FIX.id), coded('workspace_listed'))
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete')), 'nothing deleted from a list')
  host.state.listed = [SHOP]
  await ownership.forget(FIX.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-checkout-fix --force'))
})

test('reload runs code activate --reload on the owner’s version, in the background', async () => {
  const { b2c, ownership, problems } = setup()
  await assert.rejects(ownership.reload(), coded('no_owner'))
  await ownership.pick(SHOP.id)
  await settle()
  b2c.hold.add('code activate')
  await ownership.reload()
  assert.equal(ownership.snapshot().reloading, true)
  await assert.rejects(ownership.reload(), coded('sandbox_busy'))
  assert.deepEqual(b2c.held[0].args, ['code', 'activate', 'ws-shop', '--reload'])
  b2c.release(0, 'b2c_failed')
  await settle()
  assert.equal(ownership.snapshot().reloading, false)
  assert.deepEqual(problems.at(-1), { action: 'reload', code: 'b2c_failed' })
})

test('reload is refused for a version whose last deploy failed: nothing is activated', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.fail.set('code deploy', 'b2c_failed')
  await ownership.redeploy()
  await settle()
  assert.equal(stateOf(ownership), 'failed')
  await assert.rejects(ownership.reload(), coded('deploy_needed'))
  assert.ok(!b2c.commands().some((c) => c.startsWith('code activate')))
})

test('after a worker restart the owner’s watcher starts again, with no redeploy', async () => {
  const storage = memoryStorage()
  const first = await firstRun(storage)
  const deployedAt = first.ownership.snapshot().lastDeployAt

  const b2c = new FakeB2c()
  const second = setup({ storage, b2c })
  await second.ownership.restore()
  await settle()
  assert.equal(stateOf(second.ownership), 'watching')
  assert.equal(second.ownership.snapshot().restored, true)
  assert.equal(second.ownership.current()?.codeVersion, 'ws-shop')
  assert.equal(second.ownership.snapshot().lastDeployAt, deployedAt, 'the last full deploy is remembered')
  assert.deepEqual(b2c.commands(), ['code watch --code-version ws-shop'])
  assert.equal(b2c.watchers[0].options.cwd, SHOP.path)
  assert.equal(second.ownership.versionOf(SHOP.id), 'ws-shop')
})

test('a restart that cut a deploy short shows a deploy is needed: no watcher, no reload', async () => {
  const storage = memoryStorage()
  await firstRun(storage, false)

  const b2c = new FakeB2c()
  const second = setup({ storage, b2c })
  await second.ownership.restore()
  await settle()
  assert.equal(stateOf(second.ownership), 'failed')
  assert.equal(second.ownership.snapshot().reason, 'deploy_needed')
  assert.equal(second.ownership.snapshot().deployed, false)
  assert.equal(b2c.watchers.length, 0)
  await assert.rejects(second.ownership.reload(), coded('deploy_needed'))
  assert.deepEqual(b2c.commands(), [])
  await second.ownership.redeploy()
  await settle()
  assert.equal(stateOf(second.ownership), 'watching')
})

test('a pick that lands while the restore awaits the list waits for it: one owner, one watcher', async () => {
  const storage = memoryStorage()
  await firstRun(storage)

  const b2c = new FakeB2c()
  const second = setup({ storage, b2c })
  const letGo = second.host.holdList()
  const restoring = second.ownership.restore()
  await settle()
  const picking = second.ownership.pick(FIX.id)
  await settle()
  letGo()
  await Promise.all([restoring, picking])
  await settle()
  assert.equal(second.ownership.current()?.workspaceId, FIX.id, 'the pick is not undone')
  assert.equal((await second.host.workspaces.upload())?.workspace.id, FIX.id)
  assert.equal(alive(b2c).length, 1, 'never two watchers')
  assert.equal(alive(b2c)[0].options.cwd, FIX.path)

  // The next restart restores the pick, not the old owner.
  second.ownership.dispose()
  const third = setup({ storage })
  await third.ownership.restore()
  await settle()
  assert.equal(third.ownership.current()?.workspaceId, FIX.id)
})

test('an owner missing from a whole list at restart is kept and shown as not found; nothing is deleted', async () => {
  const storage = memoryStorage()
  await firstRun(storage)

  const b2c = new FakeB2c()
  b2c.codeVersions = [{ id: 'ws-shop', active: true }]
  const second = setup({ storage, b2c, listed: [FIX] })
  await second.ownership.restore()
  await settle()
  assert.equal(stateOf(second.ownership), 'failed')
  assert.equal(second.ownership.snapshot().reason, 'workspace_not_found')
  assert.equal(second.ownership.current()?.workspaceId, SHOP.id, 'kept until released or removed')
  assert.equal(second.ownership.pendingCount(), 0)
  assert.equal(b2c.watchers.length, 0)
  // The list is whole again and another workspace is picked: Shop's version stays.
  second.host.state.listed = [SHOP, FIX]
  await second.ownership.pick(FIX.id)
  await settle()
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete')))
  assert.equal(second.ownership.versionOf(SHOP.id), 'ws-shop')
})

test('a short or failing list at restart never clears the owner', async () => {
  for (const cut of ['truncated', 'fails'] as const) {
    const storage = memoryStorage()
    await firstRun(storage)
    const b2c = new FakeB2c()
    const second = setup({ storage, b2c, listed: [FIX] })
    if (cut === 'truncated') second.host.state.truncated = true
    else second.host.state.listFails = true
    await second.ownership.restore()
    await settle()
    assert.equal(second.ownership.snapshot().reason, 'workspace_list_unavailable', cut)
    assert.equal(second.ownership.current()?.workspaceId, SHOP.id, cut)
    assert.equal(await second.storage.source.get('core.uploading'), SHOP.id, cut)
    assert.deepEqual(b2c.commands(), [], cut)
  }
})

test('restore never looks at the focused workspace, and never picks one', async () => {
  const { b2c, ownership, host } = setup()
  host.state.focused = FIX.id
  await ownership.restore()
  await settle()
  assert.equal(host.state.focusReads, 0, 'the focus is never read')
  assert.equal(ownership.current(), null)
  assert.equal(stateOf(ownership), 'none')
  assert.deepEqual(b2c.commands(), [])

  const storage = memoryStorage()
  await firstRun(storage)
  const second = setup({ storage })
  second.host.state.focused = FIX.id
  await second.ownership.restore()
  await settle()
  assert.equal(second.host.state.focusReads, 0)
  assert.equal(second.ownership.current()?.workspaceId, SHOP.id)
})

test('nothing here follows the focus: changing the focused workspace never changes the owner', async () => {
  const { b2c, ownership, host } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  const commands = b2c.commands().length
  host.state.focused = FIX.id
  await settle()
  assert.equal(ownership.current()?.workspaceId, SHOP.id)
  assert.equal((await host.workspaces.upload())?.workspace.id, SHOP.id)
  assert.equal(b2c.commands().length, commands)
  assert.equal(host.state.focusReads, 0)
})

test('a workspace list that never answers fails the step with a worded reason, and the queue moves on', async () => {
  const { b2c, ownership, host, timers } = setup()
  host.state.listHangs = true
  const hung = ownership.pick(SHOP.id)
  const after = ownership.pick(FIX.id)
  await settle()
  await timers.advance(HOST_TIMEOUT_MS)
  await assert.rejects(hung, coded('workspace_list_unavailable'))
  // The pick queued behind it runs once the first one gave up; its list hangs too, and it fails alike.
  await settle()
  await timers.advance(HOST_TIMEOUT_MS)
  await assert.rejects(after, coded('workspace_list_unavailable'))
  host.state.listHangs = false
  await ownership.pick(FIX.id)
  await settle()
  assert.equal(ownership.current()?.workspaceId, FIX.id)
  assert.equal(stateOf(ownership), 'watching')
  assert.ok(b2c.commands().includes('code deploy --code-version ws-checkout-fix --activate'))
})

test('a b2c that never exits fails the step with a worded reason, and the queue moves on', async () => {
  const { b2c, ownership, host, timers } = setup()
  b2c.hold.add('code list')
  const hung = ownership.pick(SHOP.id)
  await settle()
  await timers.advance(LIST_TIMEOUT_MS)
  await assert.rejects(hung, coded('b2c_timeout'))
  assert.equal(ownership.current(), null, 'nothing taken over')
  assert.equal(await host.workspaces.upload(), null)
  assert.ok(!b2c.commands().some((c) => c.startsWith('code deploy')))
  b2c.hold.clear()
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(stateOf(ownership), 'watching')
})

test('release while a pick hangs stops the watcher at once and cancels the pick', async () => {
  const { b2c, ownership, host, storage, timers } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  host.state.listHangs = true
  const hung = ownership.pick(FIX.id)
  await settle()
  const released = ownership.release()
  // At once, before the hanging pick has given up.
  assert.ok(b2c.watchers[0].stopped, 'the watcher stops without waiting on the queue')
  assert.equal(stateOf(ownership), 'none')
  assert.equal(ownership.current(), null)
  await timers.advance(HOST_TIMEOUT_MS)
  await assert.rejects(hung)
  await released
  assert.equal(await storage.source.get('sandbox.owner'), null, 'the stored owner is cleared once its turn comes')
  assert.equal(await host.workspaces.upload(), null)
  assert.ok(!b2c.commands().includes('code deploy --code-version ws-checkout-fix --activate'), 'the cancelled pick deploys nothing')
  assert.equal(alive(b2c).length, 0)
})

test('dispose: a running pick stops at its next wait and a queued one never starts; nothing is deployed', async () => {
  const { b2c, ownership } = setup()
  b2c.hold.add('code list')
  const running = ownership.pick(SHOP.id)
  await settle()
  const queued = ownership.pick(FIX.id)
  ownership.dispose()
  b2c.release()
  await assert.rejects(running, coded('disposed'))
  await assert.rejects(queued, coded('disposed'))
  await settle()
  assert.ok(!b2c.commands().some((c) => c.startsWith('code deploy') || c.startsWith('code activate')), b2c.commands().join(', '))
  assert.equal(b2c.watchers.length, 0)
  await assert.rejects(ownership.redeploy(), coded('disposed'))
})

test('the deploy record is written before the owner, so a crash between them never shows a stale version as deployed', async () => {
  const storage = memoryStorage()
  const writes: string[] = []
  const set = storage.source.set
  storage.source.set = async (key, value) => {
    writes.push(key)
    await set(key, value)
  }
  const { ownership } = setup({ storage })
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.pick(FIX.id)
  await settle()
  writes.length = 0
  await ownership.pick(SHOP.id)
  const deploys = writes.indexOf('sandbox.deploys')
  const owner = writes.indexOf('sandbox.owner')
  assert.ok(deploys !== -1 && owner !== -1 && deploys < owner, writes.join(', '))
})

// ---------------------------------------------------------------------------------------------
// One sandbox at a time, chosen among the file's configs

const OTHER_SANDBOX = 'sandbox-02.example.com'

test('choosing another sandbox while a workspace uploads stops its watcher; it needs a deploy, checked on the new one', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  // Another entry with the same host is the same sandbox: nothing stops.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(alive(b2c).length, 1)

  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  assert.equal(alive(b2c).length, 0, 'the watcher stopped')
  assert.deepEqual([stateOf(ownership), ownership.snapshot().reason, ownership.snapshot().deployed], ['failed', 'sandbox_changed', false])
  assert.equal(ownership.current()?.workspaceId, SHOP.id, 'it is still the uploading workspace')
  // Nothing is activated before a deploy.
  await assert.rejects(ownership.reload(), coded('sandbox_changed'))

  // The new sandbox holds a version named as Shop's: someone else's. The deploy takes a new name.
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-shop', active: true })
  const before = b2c.runs.length
  await ownership.redeploy()
  await settle()
  const commands = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.ok(commands.indexOf('code list') !== -1 && commands.indexOf('code list') < commands.indexOf('code deploy --code-version ws-shop-2 --activate'), commands.join(' | '))
  assert.ok(!commands.includes('code deploy --code-version ws-shop --activate'), 'the name in use there is not deployed')
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(ownership.current()?.codeVersion, 'ws-shop-2')
  assert.equal(ownership.snapshot().deployed, true)
  assert.equal(alive(b2c).length, 1)
  // Shop's first version is ours on the first sandbox: queued there, not deletable from here.
  assert.deepEqual(ownership.stuckVersions(), ['ws-shop'])
})

test('a deploy under way is abandoned when another sandbox is chosen: its late end starts no watcher', async () => {
  const { b2c, ownership } = setup()
  b2c.hold.add('code deploy')
  await ownership.pick(SHOP.id)
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  assert.equal(ownership.snapshot().reason, 'sandbox_changed')
  assert.equal(b2c.watchers.length, 0)
})

test('a version of another sandbox is never deleted: it is not deletable until its sandbox is chosen again', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  // Another sandbox is chosen; it holds a version of the same name, which is not ours.
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-checkout-fix', active: false })
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  const before = b2c.runs.length
  await ownership.removed(FIX.id)
  await settle()
  assert.deepEqual(b2c.runs.slice(before).map((run) => run.args.join(' ')), [], 'no list and no delete on the other sandbox')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'), 'the other one’s stays')
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'), 'ours waits on its own sandbox')
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])
  assert.equal(ownership.pendingCount(), 0)

  // The first sandbox again: the version is deleted from it.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-checkout-fix --force'))
  assert.ok(!b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'))
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'))
  assert.deepEqual(ownership.stuckVersions(), [])
})

test('a version an older worker kept with no sandbox id is never deleted, nor watched again after a restart', async () => {
  const storage = memoryStorage({
    'sandbox.owner': { workspaceId: SHOP.id, codeVersion: 'ws-shop', name: 'Shop' },
    'sandbox.versions': { [SHOP.id]: 'ws-shop', [FIX.id]: 'ws-checkout-fix' },
    'sandbox.deploys': { [SHOP.id]: { at: 1, complete: true }, [FIX.id]: { at: 1, complete: true } },
    'sandbox.roots': { [SHOP.id]: SHOP.path, [FIX.id]: FIX.path }
  })
  const b2c = new FakeB2c()
  b2c.codeVersions = [
    { id: 'ws-shop', active: true },
    { id: 'ws-checkout-fix', active: false }
  ]
  const { ownership } = setup({ storage, b2c })
  await ownership.restore()
  await settle()
  // Nothing proves which sandbox its deploy went to: a deploy here is needed first.
  assert.deepEqual([stateOf(ownership), ownership.snapshot().reason], ['failed', 'deploy_needed'])
  assert.equal(b2c.watchers.length, 0)
  await ownership.removed(FIX.id)
  await settle()
  assert.ok(!b2c.commands().some((command) => command.startsWith('code delete')))
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])
})

test('after a restart a version is watched again only on the sandbox it was deployed to', async () => {
  const storage = memoryStorage()
  await firstRun(storage)
  const b2c = new FakeB2c()
  b2c.sandboxHost = OTHER_SANDBOX
  const second = setup({ storage, b2c })
  await second.ownership.restore()
  await settle()
  assert.deepEqual([stateOf(second.ownership), second.ownership.snapshot().reason], ['failed', 'sandbox_changed'])
  assert.deepEqual(b2c.commands(), [], 'no watcher on the other sandbox')
})

test('review fault 1: a choice made during a deletion pass never sends a delete to the sandbox chosen meanwhile', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  // The other sandbox holds a version of the same name: someone else's.
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-checkout-fix', active: false })
  // The person chooses it while the pass lists the versions (no event reaches ownership yet).
  b2c.after.set('code list', () => {
    b2c.after.clear()
    b2c.sandboxHost = OTHER_SANDBOX
  })
  await ownership.removed(FIX.id)
  await settle()
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'), 'the other sandbox’s version is untouched')
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'), 'ours waits on its own sandbox')
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'], 'not deletable while another sandbox is chosen')
  // The first sandbox again: deleted there, and only there.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.ok(!b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'))
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'))
  assert.ok(b2c.runs.filter((run) => run.args[1] === 'delete').every((run) => run.host === SANDBOX_HOST))
})

test('review fault 2: a name kept for a workspace is used on another sandbox only once that sandbox’s list shows it free', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  // The other sandbox holds a version named as the fix's: someone else's, and active.
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-checkout-fix', active: true })
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  const before = b2c.runs.length
  await ownership.pick(FIX.id)
  await settle()
  const commands = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.equal(commands[0], 'code list', 'the new sandbox is asked first')
  assert.ok(commands.includes('code deploy --code-version ws-checkout-fix-2 --activate'), commands.join(' | '))
  assert.ok(!commands.some((command) => / ws-checkout-fix( |$)/.test(command)), 'the name in use there is never deployed, watched or deleted')
  assert.equal(ownership.versionOf(FIX.id), 'ws-checkout-fix-2')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'), 'the other one’s version stays')
  // The old name's version is ours on the first sandbox: queued to be deleted there, not deletable here.
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])

  // Back on the first sandbox: the new name is checked there too, and the old version deleted there.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await ownership.pick(FIX.id)
  await settle()
  assert.ok(!b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix-2' && version.active))
  // The old name is gone from the first sandbox; the new name's copy on the other one is queued there.
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix-2'])
  // Checked once per sandbox: a pick on a sandbox already checked lists nothing.
  const again = b2c.runs.length
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.pick(FIX.id)
  await settle()
  // The only lists are each deploy's own, asking whether its version is active there.
  const later = b2c.runs.slice(again).map((run) => run.args.join(' '))
  assert.equal(later.filter((command) => command === 'code list').length, later.filter((command) => command.startsWith('code deploy')).length, later.join(' | '))
})

test('review fault 3: a deploy, a watcher and a reload reach only the sandbox their operation began on', async () => {
  // The choice changes between the pick reading the sandbox's id and the deploy starting.
  const first = setup()
  first.b2c.after.set('code list', () => {
    first.b2c.after.clear()
    first.b2c.sandboxHost = OTHER_SANDBOX
  })
  await first.ownership.pick(SHOP.id)
  await settle()
  assert.ok(!first.b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-shop'), 'nothing deployed on the other sandbox')
  assert.deepEqual([stateOf(first.ownership), first.ownership.snapshot().reason], ['failed', 'sandbox_changed'])

  // A deploy that ends after the choice changed starts no watcher on the new sandbox.
  const second = setup()
  second.b2c.hold.add('code deploy')
  await second.ownership.pick(SHOP.id)
  await settle()
  second.b2c.sandboxHost = OTHER_SANDBOX
  second.b2c.release()
  await settle()
  assert.equal(second.b2c.watchers.length, 0)
  assert.equal(second.ownership.snapshot().reason, 'sandbox_changed')

  // A reload asked once another sandbox is chosen activates nothing there.
  const third = setup()
  await third.ownership.pick(SHOP.id)
  await settle()
  third.b2c.sandboxHost = OTHER_SANDBOX
  await third.ownership.reload()
  await settle()
  assert.ok(!third.b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-shop'))
  assert.equal(third.problems.at(-1)?.code, 'sandbox_changed')
})

test('the first sandbox chosen again: an owner whose version is whole there is watched again, with no deploy', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  assert.deepEqual([stateOf(ownership), ownership.snapshot().reason], ['failed', 'sandbox_changed'])
  const before = b2c.runs.length
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(ownership.snapshot().deployed, true)
  assert.deepEqual(b2c.runs.slice(before).map((run) => run.args.join(' ')), ['code watch --code-version ws-shop'])
  assert.equal(alive(b2c).length, 1)
})

test('review round 3: a pick on another sandbox queues the copy left on the one its record names, deleted there only', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  // The fix is picked on the other sandbox, where its name is free: the same name goes there.
  await ownership.pick(FIX.id)
  await settle()
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix' && version.active))
  // Its copy on the first sandbox is queued there: not deletable while the other is chosen.
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])
  // The first sandbox chosen again (Shop's version is active there): deleted there, only there.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.ok(!b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-checkout-fix'), 'the copy on the first sandbox is deleted')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'), 'the one on the other sandbox stays')
  assert.ok(b2c.runs.filter((run) => run.args[1] === 'delete').every((run) => run.host === SANDBOX_HOST))
})

test('review round 3: a deploy that failed after it began uploading leaves a copy, tracked with its sandbox from the start', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  // On the other sandbox the upload lands, then the activation fails.
  b2c.fail.set('code deploy', 'b2c_failed')
  b2c.sideEffects.set('code deploy', () => void b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-shop', active: false }))
  await ownership.redeploy()
  await settle()
  assert.equal(ownership.snapshot().reason, 'b2c_failed')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-shop' && !version.active), 'the failed copy is there, not active')
  b2c.fail.clear()
  b2c.sideEffects.clear()
  // Back on the first sandbox, Shop deploys there again: the failed copy is queued on the other.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && version.active), 'the first sandbox’s version is never deleted')
  assert.deepEqual(ownership.stuckVersions(), ['ws-shop'], 'its copy on the other sandbox waits for that sandbox')
  // The other sandbox chosen: the failed copy is deleted there.
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  assert.ok(!b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-shop'))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop'))
})

test('review round 3: returning to a sandbox whose copy is queued takes it out of the queue instead of deleting it', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  // Shop's copy on the first sandbox is queued there.
  assert.deepEqual(ownership.stuckVersions(), ['ws-shop'])
  // Back to the first sandbox and deployed there again: that copy is deployed over, not deleted;
  // the copy now queued is the other sandbox's.
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  assert.ok(!b2c.runs.some((run) => run.args[1] === 'delete' && run.host === SANDBOX_HOST), 'nothing deleted on the first sandbox')
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && version.active))
  assert.deepEqual(ownership.stuckVersions(), ['ws-shop'], 'the other sandbox’s copy waits for it')
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  // Shop's copy is the active one there (no other version was activated): kept until one is.
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-shop'))
  assert.equal(ownership.pendingCount(), 1, 'waiting for another version to be active there')
})

test('review round 3: a queued version stored as the previous shape kept it (one sandbox id) is still read and deleted there', async () => {
  const storage = memoryStorage({
    'sandbox.pending': ['ws-old'],
    'sandbox.pendingRoots': { 'ws-old': SHOP.path },
    'sandbox.pendingSandboxes': { 'ws-old': `id:${SANDBOX_HOST}` }
  })
  const b2c = new FakeB2c()
  b2c.versionsOn(SANDBOX_HOST).push({ id: 'ws-old', active: false }, { id: 'ws-live', active: true })
  const { ownership } = setup({ storage, b2c })
  await ownership.restore()
  await settle()
  assert.ok(!b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-old'))
  assert.equal(ownership.pendingCount(), 0)
})

test('review round 3: a name the previous plugin kept, present on the sandbox at pick, is replaced and the old one kept as not deletable', async () => {
  const legacy = () =>
    memoryStorage({
      'sandbox.versions': { [SHOP.id]: 'ws-shop' },
      'sandbox.deploys': { [SHOP.id]: { at: 1, complete: true } },
      'sandbox.roots': { [SHOP.id]: SHOP.path }
    })
  // Present on the sandbox: a new name, and nothing deployed to or deleted under the old one.
  const present = new FakeB2c()
  present.versionsOn(SANDBOX_HOST).push({ id: 'ws-shop', active: true })
  const first = setup({ storage: legacy(), b2c: present })
  await first.ownership.restore()
  await first.ownership.pick(SHOP.id)
  await settle()
  const commands = present.commands()
  assert.equal(commands[0], 'code list')
  assert.ok(commands.includes('code deploy --code-version ws-shop-2 --activate'), commands.join(' | '))
  assert.ok(!commands.some((command) => / ws-shop( |$)/.test(command)), 'nothing deployed to, watched or deleted under the old name')
  assert.equal(first.ownership.versionOf(SHOP.id), 'ws-shop-2')
  assert.deepEqual(first.ownership.stuckVersions(), ['ws-shop'], 'the old one kept, as not deletable')
  assert.ok(present.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop'))
  // Its twin: the name absent from the list keeps the name.
  const absent = new FakeB2c()
  const second = setup({ storage: legacy(), b2c: absent })
  await second.ownership.restore()
  await second.ownership.pick(SHOP.id)
  await settle()
  assert.deepEqual(absent.commands().slice(0, 3), ['code list', 'code list', 'code deploy --code-version ws-shop --activate'])
  assert.equal(second.ownership.versionOf(SHOP.id), 'ws-shop')
  assert.deepEqual(second.ownership.stuckVersions(), [])
})

test('review round 4: a delete of a copy and a deploy of that version on that sandbox never overlap, and the copy queued meanwhile stays', async () => {
  const { b2c, ownership } = setup()
  // Shop deploys on the first sandbox, then on the other: its copy on the first is queued there.
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  // Another version is made active on the first sandbox, so the copy there is deletable.
  b2c.onSandbox.set(SANDBOX_HOST, [
    { id: 'ws-shop', active: false },
    { id: 'ws-someone', active: true }
  ])
  // The first sandbox is chosen again: the pass issues the delete, which takes its time.
  b2c.hold.add('code delete')
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.equal(b2c.held.filter((held) => held.args[1] === 'delete').length, 1, 'the delete is under way')
  // Deploy is pressed right away: it waits for nothing, and never goes over the copy being deleted.
  await ownership.redeploy()
  await settle()
  const deploysOnFirst = () => b2c.runs.filter((run) => run.args.join(' ') === 'code deploy --code-version ws-shop --activate' && run.host === SANDBOX_HOST).length
  assert.equal(deploysOnFirst(), 1, 'only the first deploy of Shop on the first sandbox, none while its delete runs')
  assert.ok(b2c.runs.some((run) => run.args.join(' ') === 'code deploy --code-version ws-shop-2 --activate' && run.host === SANDBOX_HOST), 'a new name instead')
  assert.equal(stateOf(ownership), 'watching')
  // The delete ends: the old copy is gone from the first sandbox, the new one active there.
  b2c.hold.clear()
  b2c.release(b2c.held.findIndex((held) => held.args[1] === 'delete'))
  b2c.onSandbox.set(SANDBOX_HOST, b2c.versionsOn(SANDBOX_HOST).filter((version) => version.id !== 'ws-shop'))
  await settle()
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop-2' && version.active))
  assert.equal(deploysOnFirst(), 1)
  // The old name's copy on the other sandbox is still in the queue, waiting for that sandbox.
  assert.deepEqual(ownership.stuckVersions(), ['ws-shop'])
})

test('review round 4: a copy queued while a deletion pass runs is still in the queue once it ends', async () => {
  const { b2c, ownership } = setup()
  await ownership.pick(FIX.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  // The fix goes to the other sandbox: its copy on the first one is queued there.
  await ownership.pick(FIX.id)
  await settle()
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'])
  // The first sandbox chosen again: the pass deletes the fix's copy there, slowly.
  b2c.hold.add('code delete')
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.equal(b2c.held.filter((held) => held.args[1] === 'delete').length, 1)
  // Meanwhile the fix's workspace is removed: its copy on the other sandbox is queued too.
  await ownership.removed(FIX.id)
  b2c.hold.clear()
  b2c.release(b2c.held.findIndex((held) => held.args[1] === 'delete'))
  await settle()
  await ownership.deletePending()
  // The first sandbox's copy is done with; the other sandbox's is still queued, waiting for it.
  assert.deepEqual(ownership.stuckVersions(), ['ws-checkout-fix'], 'the copy queued meanwhile is still queued')
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  b2c.onSandbox.set(OTHER_SANDBOX, [
    ...b2c.versionsOn(OTHER_SANDBOX).map((version) => ({ ...version, active: false })),
    { id: 'ws-someone', active: true }
  ])
  await ownership.deletePending()
  assert.ok(!b2c.versionsOn(OTHER_SANDBOX).some((version) => version.id === 'ws-checkout-fix'), 'deleted there in the end')
  assert.equal(ownership.pendingCount() + ownership.stuckVersions().length, 0)
})

test('review round 5: a copy whose delete timed out is never deployed over, even after a restart, until a fresh list shows it gone', async () => {
  const storage = memoryStorage()
  const b2c = new FakeB2c()
  const first = setup({ storage, b2c })
  // Shop deploys on the first sandbox, then on the other: its copy on the first is queued there.
  await first.ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await first.ownership.sandboxChanged()
  await first.ownership.redeploy()
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST, [
    { id: 'ws-shop', active: false },
    { id: 'ws-someone', active: true }
  ])
  // Back on the first sandbox, the delete of that copy times out and the version is still listed:
  // Salesforce may still be deleting it.
  b2c.fail.set('code delete', 'b2c_timeout')
  b2c.changeSandbox(SANDBOX_HOST)
  await first.ownership.sandboxChanged()
  await settle()
  assert.deepEqual(storage.data.get('sandbox.unsettledCopies'), { 'ws-shop': [`id:${SANDBOX_HOST}`] }, 'kept as unsettled, in storage')
  first.ownership.dispose()

  // The worker restarts (its pass tries again, and times out again), and Deploy is pressed there.
  const second = setup({ storage, b2c })
  await second.ownership.restore()
  await settle()
  const before = b2c.runs.length
  await second.ownership.redeploy()
  await settle()
  const commands = b2c.runs.slice(before).map((run) => `${run.args.join(' ')} @ ${run.host}`)
  assert.ok(!commands.some((command) => command.startsWith('code deploy --code-version ws-shop --activate')), commands.join(' | '))
  assert.ok(commands.includes(`code deploy --code-version ws-shop-2 --activate @ ${SANDBOX_HOST}`), 'a new name instead')
  assert.equal(second.ownership.current()?.codeVersion, 'ws-shop-2')
  // Salesforce ends the delete it went on with: renamed. The next pass sees it settled.
  b2c.fail.clear()
  b2c.onSandbox.set(
    SANDBOX_HOST,
    b2c.versionsOn(SANDBOX_HOST).map((version) => (version.id === 'ws-shop' ? { ...version, id: '.deleted_1_ws-shop' } : version))
  )
  await second.ownership.deletePending()
  assert.equal(storage.data.get('sandbox.unsettledCopies') && Object.keys(storage.data.get('sandbox.unsettledCopies') as object).length, 0, 'settled')
})

test('review round 5: an unsettled copy a fresh list shows gone is settled, and its name is deployed there again', async () => {
  const storage = memoryStorage({
    'sandbox.owner': { workspaceId: SHOP.id, codeVersion: 'ws-shop', name: 'Shop' },
    'sandbox.versions': { [SHOP.id]: 'ws-shop' },
    'sandbox.deploys': { [SHOP.id]: { at: 1, complete: true, sandbox: `id:${SANDBOX_HOST}` } },
    'sandbox.roots': { [SHOP.id]: SHOP.path },
    'sandbox.unsettledCopies': { 'ws-shop': [`id:${SANDBOX_HOST}`] }
  })
  const b2c = new FakeB2c()
  const { ownership } = setup({ storage, b2c })
  await ownership.restore()
  await settle()
  b2c.watchers.forEach((watcher) => watcher.stop())
  await ownership.redeploy()
  await settle()
  assert.ok(b2c.commands().includes('code deploy --code-version ws-shop --activate'), b2c.commands().join(' | '))
  assert.deepEqual(storage.data.get('sandbox.unsettledCopies'), {})
})

test('review round 6: a deploy that lands while the pass stores its mark is never deleted after it', async () => {
  const storage = memoryStorage()
  // The write of the marks can be held, as a slow storage would.
  const write = storage.source.set
  let gate: Promise<void> | null = null
  let opened: () => void = () => {}
  storage.source.set = async (key, value) => {
    if (key === 'sandbox.unsettledCopies' && gate) {
      const wait = gate
      gate = null
      await wait
    }
    return write(key, value)
  }
  const b2c = new FakeB2c()
  const { ownership } = setup({ storage, b2c })
  // Shop on the first sandbox, then the other: its copy on the first is queued there.
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST, [
    { id: 'ws-shop', active: false },
    { id: 'ws-someone', active: true }
  ])
  // The first sandbox again: the pass decides to delete that copy, marks it, and its write waits.
  gate = new Promise<void>((resolve) => (opened = resolve))
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  // Meanwhile the copy is gone from the sandbox (an earlier delete Salesforce finished), and
  // Deploy is pressed: the deploy finds it gone, settles it and deploys the name there.
  b2c.onSandbox.set(SANDBOX_HOST, [{ id: 'ws-someone', active: true }])
  const deploying = ownership.redeploy()
  await settle()
  // The mark's write lands: the pass looks again and deletes nothing; the deploy goes on.
  opened()
  await deploying
  await settle()
  await ownership.deletePending()
  assert.ok(b2c.runs.some((run) => run.args.join(' ') === 'code deploy --code-version ws-shop --activate' && run.host === SANDBOX_HOST), 'deployed there')
  const onFirst = b2c.runs.filter((run) => run.host === SANDBOX_HOST).map((run) => run.args.join(' '))
  assert.ok(!onFirst.includes('code delete ws-shop --force'), onFirst.join(' | '))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && version.active), 'still there, and active')
  assert.deepEqual(storage.data.get('sandbox.unsettledCopies'), {}, 'no mark left on a copy not deleted')
})

test('review round 6: a stuck version a person forgets takes its unsettled mark with it', async () => {
  const storage = memoryStorage({
    'sandbox.pending': ['ws-old'],
    'sandbox.pendingRoots': { 'ws-old': SHOP.path },
    'sandbox.pendingSandboxes': { 'ws-old': ['id:sandbox-09.example.com'] },
    'sandbox.unsettledCopies': { 'ws-old': ['id:sandbox-09.example.com'] }
  })
  const { ownership } = setup({ storage })
  await ownership.restore()
  await settle()
  assert.deepEqual(ownership.stuckVersions(), ['ws-old'])
  await ownership.dropStuck('ws-old')
  assert.deepEqual(storage.data.get('sandbox.unsettledCopies'), {})
})

test('review round 7: a deploy never takes a name over our own delete of it still in flight, even once a list shows it gone', async () => {
  const { b2c, ownership } = setup()
  // Shop on the first sandbox, then the other: its copy on the first is queued there.
  await ownership.pick(SHOP.id)
  await settle()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST, [
    { id: 'ws-shop', active: false },
    { id: 'ws-someone', active: true }
  ])
  // The first sandbox again: the pass issues the delete, which has not returned.
  b2c.hold.add('code delete')
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.equal(b2c.held.filter((held) => held.args[1] === 'delete').length, 1, 'our delete is in flight')
  // A fresh list no longer shows the copy, while our delete has not returned.
  b2c.onSandbox.set(SANDBOX_HOST, [{ id: 'ws-someone', active: true }])
  await ownership.redeploy()
  await settle()
  const onFirst = b2c.runs.filter((run) => run.host === SANDBOX_HOST).map((run) => run.args.join(' '))
  assert.equal(onFirst.filter((run) => run === 'code deploy --code-version ws-shop --activate').length, 1, `only the first deploy of the name: ${onFirst.join(' | ')}`)
  assert.ok(onFirst.includes('code deploy --code-version ws-shop-2 --activate'), 'a new name instead, at once')
  assert.equal(stateOf(ownership), 'watching')
  // The delete returns: the old copy settles and leaves the first sandbox's queue.
  b2c.hold.clear()
  b2c.release(b2c.held.findIndex((held) => held.args[1] === 'delete'))
  await settle()
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop-2' && version.active))
})

// ---------------------------------------------------------------------------------------------
// A deploy to the version already active (b2c's SCAPI backend refuses to activate it again)

/** Shop deployed and active on the sandbox, then released: its version stays the active one. */
async function activeAndReleased() {
  const context = setup()
  context.b2c.refuseActiveActivation = true
  await context.ownership.pick(SHOP.id)
  await settle()
  await context.ownership.release()
  await settle()
  assert.ok(context.b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && version.active), 'left active')
  return context
}

test('review round 8: a deploy to the version already active uploads without --activate and watches, and never activates or reloads by itself', async () => {
  const { b2c, ownership, notices, problems } = await activeAndReleased()
  const before = b2c.runs.length
  await ownership.pick(SHOP.id)
  await settle()
  const picked = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.deepEqual(picked, ['code list', 'code deploy --code-version ws-shop', 'code watch --code-version ws-shop'], picked.join(' | '))
  assert.equal(stateOf(ownership), 'watching')
  assert.equal(ownership.snapshot().deployed, true)
  assert.deepEqual(notices.at(-1), { kind: 'deployed', workspace: 'Shop', codeVersion: 'ws-shop' })
  assert.deepEqual(problems.filter((problem) => problem.code !== null), [])
  // Every call of it on the sandbox the pick began on.
  for (const run of b2c.runs.slice(before)) assert.equal(run.options.sandboxId, `id:${SANDBOX_HOST}`)
  // Deploy everything again: the same.
  const again = b2c.runs.length
  await ownership.redeploy()
  await settle()
  const redeployed = b2c.runs.slice(again).map((run) => run.args.join(' '))
  assert.deepEqual(redeployed, ['code list', 'code deploy --code-version ws-shop', 'code watch --code-version ws-shop'], redeployed.join(' | '))
  assert.equal(stateOf(ownership), 'watching')
  // Nothing else was ever made active on the sandbox meanwhile.
  assert.ok(!b2c.runs.some((run) => run.args[1] === 'activate'))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && version.active))
})

test('a deploy to a version the list shows inactive keeps --activate', async () => {
  const { b2c, ownership } = setup()
  b2c.refuseActiveActivation = true
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.pick(FIX.id)
  await settle()
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-shop' && !version.active))
  const before = b2c.runs.length
  await ownership.pick(SHOP.id)
  await settle()
  const commands = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.ok(commands.includes('code deploy --code-version ws-shop --activate'), commands.join(' | '))
  assert.ok(!commands.some((command) => command.startsWith('code activate')), 'no reload')
  assert.equal(stateOf(ownership), 'watching')
})

test('review round 8: the list unavailable, b2c’s refusal after the upload is taken as the version being active, with no reload', async () => {
  const { b2c, ownership, problems } = await activeAndReleased()
  b2c.fail.set('code list', 'b2c_timeout')
  const before = b2c.runs.length
  await ownership.pick(SHOP.id)
  await settle()
  const commands = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.deepEqual(commands, ['code list', 'code deploy --code-version ws-shop --activate', 'code watch --code-version ws-shop'], commands.join(' | '))
  assert.equal(stateOf(ownership), 'watching', 'deployed, not failed')
  assert.equal(ownership.snapshot().deployed, true)
  assert.deepEqual(problems.filter((problem) => problem.code !== null), [])
  // Any other failure of the deploy is still one.
  const other = setup()
  await other.ownership.pick(SHOP.id)
  await settle()
  other.b2c.fail.set('code list', 'b2c_timeout')
  other.b2c.fail.set('code deploy', 'b2c_failed')
  await other.ownership.redeploy()
  await settle()
  assert.deepEqual([stateOf(other.ownership), other.ownership.snapshot().reason], ['failed', 'b2c_failed'])
})


test('b2c’s refusal to activate the active version is recognised by Salesforce’s sentence naming that version, not by b2c’s own words', () => {
  const refused = (detail: string | null, code = 'b2c_failed') => Object.assign(new Error(code), { code, detail })
  // b2c 2.11.0's message, as a real sandbox answered it.
  assert.ok(isActiveRefusal(refused(activeRefusal('ws-shop')), 'ws-shop'))
  // Salesforce's sentence alone (b2c's words translated), any letter case, a typographic apostrophe.
  assert.ok(isActiveRefusal(refused("La activación falló: The code version 'ws-shop' is active and can't be changed."), 'ws-shop'))
  assert.ok(isActiveRefusal(refused('the code version ‘ws-shop’ is active and can’t be changed'), 'ws-shop'))
  assert.ok(isActiveRefusal(refused("The code version 'v1.2' is active and cannot be changed."), 'v1.2'))
  // Another version, another failure, another code, no message: not it.
  assert.ok(!isActiveRefusal(refused(activeRefusal('ws-shop-2')), 'ws-shop'))
  assert.ok(!isActiveRefusal(refused("The code version 'v1x2' is active and can't be changed."), 'v1.2'), 'the name is matched literally')
  assert.ok(!isActiveRefusal(refused('Cartridges were deployed, but code version "ws-shop" could not be activated: 403 Forbidden'), 'ws-shop'))
  assert.ok(!isActiveRefusal(refused(activeRefusal('ws-shop'), 'b2c_timeout'), 'ws-shop'))
  assert.ok(!isActiveRefusal(refused(null), 'ws-shop'))
  assert.ok(!isActiveRefusal(null, 'ws-shop'))
})

test('review round 8: a Reload that fails and leaves another version active stops the upload and says so, activating nothing to repair it', async () => {
  const reloadFailing = async (effect: ((b2c: FakeB2c) => void) | null) => {
    const context = setup()
    const { b2c, ownership } = context
    b2c.versionsOn(SANDBOX_HOST).push({ id: 'ws-someone', active: false })
    await ownership.pick(SHOP.id)
    await settle()
    assert.equal(stateOf(ownership), 'watching')
    // b2c's reload activates another version first; its second step fails.
    b2c.fail.set('code activate', 'b2c_failed')
    if (effect) b2c.sideEffects.set('code activate', () => effect(b2c))
    const before = b2c.runs.length
    await ownership.reload()
    await settle()
    return { ...context, after: b2c.runs.slice(before) }
  }
  // Left on someone else's version: the upload stops, failed with a reason of its own.
  const left = await reloadFailing((b2c) => b2c.activateOn(SANDBOX_HOST, 'ws-someone'))
  assert.deepEqual([stateOf(left.ownership), left.ownership.snapshot().reason], ['failed', 'not_active'])
  assert.equal(left.ownership.snapshot().deployed, false, 'no whole deploy shown')
  assert.equal(alive(left.b2c).length, 0, 'no watcher uploads into a version that does not run')
  assert.deepEqual(left.problems.at(-1), { action: 'reload', code: 'b2c_failed' })
  // Looked at on that sandbox, and nothing activated after it.
  assert.deepEqual(left.after.map((run) => run.args.join(' ')), ['code activate ws-shop --reload', 'code list'])
  for (const run of left.after) assert.equal(run.options.sandboxId, `id:${SANDBOX_HOST}`)
  assert.ok(left.b2c.versionsOn(SANDBOX_HOST).some((version) => version.id === 'ws-someone' && version.active))
  // Deploy all is what makes it ours again: the list shows it inactive, so with --activate.
  left.b2c.fail.clear()
  left.b2c.sideEffects.clear()
  const again = left.b2c.runs.length
  await left.ownership.redeploy()
  await settle()
  assert.ok(left.b2c.runs.slice(again).some((run) => run.args.join(' ') === 'code deploy --code-version ws-shop --activate'))
  assert.equal(stateOf(left.ownership), 'watching')

  // Still the active one: the reload's problem alone, the upload goes on.
  const kept = await reloadFailing(null)
  assert.equal(stateOf(kept.ownership), 'watching')
  assert.equal(kept.ownership.snapshot().deployed, true)
  assert.deepEqual(kept.problems.at(-1), { action: 'reload', code: 'b2c_failed' })

  // The list cannot say: nothing is guessed, the reload's problem alone.
  const unknown = await reloadFailing((b2c) => {
    b2c.activateOn(SANDBOX_HOST, 'ws-someone')
    b2c.fail.set('code list', 'b2c_timeout')
  })
  assert.equal(stateOf(unknown.ownership), 'watching')
  assert.deepEqual(unknown.problems.at(-1), { action: 'reload', code: 'b2c_failed' })
})

// ---------------------------------------------------------------------------------------------
// Code versions named after a workspace's ticket

/** A workspace whose name holds no ticket and whose branch holds `ABC-1234`; and one whose name holds it. */
const CART: Listed = { id: 'w-cart', kind: 'worktree', name: 'Cart', path: 'C:/work/cart', branch: 'feature/abc-1234-fix-cart', hostId: 'local' }
const CART_AGAIN: Listed = { id: 'w-cart-again', kind: 'worktree', name: 'abc-1234 again', path: 'C:/work/cart-again', branch: 'main', hostId: 'local' }

test('a ticket names the version: picked, it is deployed and watched as ABC-1234, with no prefix', async () => {
  const { b2c, ownership } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  assert.deepEqual(b2c.commands(), ['code list', 'code list', 'code deploy --code-version ABC-1234 --activate', 'code watch --code-version ABC-1234'])
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234')
  assert.equal(stateOf(ownership), 'watching')
  // A workspace with no ticket is named as before.
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(ownership.versionOf(SHOP.id), 'ws-shop')
})

test('two workspaces of one ticket get ABC-1234 and ABC-1234-2', async () => {
  const { ownership } = setup({ listed: [CART, CART_AGAIN], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  await ownership.pick(CART_AGAIN.id)
  await settle()
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234')
  assert.equal(ownership.versionOf(CART_AGAIN.id), 'ABC-1234-2')
})

test('a ticket version listed on the sandbox in another letter case is the same one: never deployed over, ABC-1234-2 instead', async () => {
  const b2c = new FakeB2c()
  // Someone else's version of that ticket, in lower case: Salesforce compares names in any case.
  b2c.codeVersions = [{ id: 'abc-1234', active: true }]
  const { ownership } = setup({ b2c, listed: [CART], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234-2')
  assert.ok(!b2c.commands().some((command) => /--code-version ABC-1234( |$)/.test(command)), 'ABC-1234 is never deployed or watched')
  assert.deepEqual(
    b2c.codeVersions.map((v) => v.id),
    ['abc-1234', 'ABC-1234-2'],
    'the existing one is left alone'
  )
})

test('a ticket version moved to a sandbox that holds that name takes ABC-1234-2; the first copy waits on its own sandbox', async () => {
  const { b2c, ownership } = setup({ listed: [CART], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  assert.equal(ownership.current()?.codeVersion, 'ABC-1234')
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'abc-1234', active: true })
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await ownership.redeploy()
  await settle()
  assert.equal(ownership.current()?.codeVersion, 'ABC-1234-2')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((v) => v.id === 'abc-1234' && !v.active), 'the other one’s stays, no longer active')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((v) => v.id === 'ABC-1234-2' && v.active))
  assert.deepEqual(ownership.stuckVersions(), ['ABC-1234'], 'ours is queued on its own sandbox, not deletable from here')
})

test('a workspace that has a version keeps it once ticket keys are set', async () => {
  const storage = memoryStorage()
  const first = setup({ storage, listed: [CART] })
  await first.ownership.pick(CART.id)
  await settle()
  assert.equal(first.ownership.versionOf(CART.id), 'ws-cart')
  first.ownership.dispose()

  const second = setup({ storage, listed: [CART], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await second.ownership.redeploy()
  await settle()
  assert.equal(second.ownership.versionOf(CART.id), 'ws-cart')
  assert.ok(second.b2c.commands().some((command) => command.startsWith('code deploy --code-version ws-cart')))
  assert.ok(!second.b2c.commands().some((command) => command.includes('ABC-1234')))
})

// ---------------------------------------------------------------------------------------------
// Review of the ticket names: a version is deployed over, activated or deleted on a sandbox only
// when a deploy of it there by its workspace shows it is the workspace's own; and one rule for
// comparing names (`sameVersion`), the name sent to b2c being the one the sandbox lists.

/** Cart picked with the key ABC, its deploy failing before it uploaded anything; then a person makes ABC-1234 by hand. */
async function failedThenMadeByHand() {
  const context = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  context.b2c.fail.set('code deploy', 'b2c_failed')
  await context.ownership.pick(CART.id)
  await settle()
  assert.equal(stateOf(context.ownership), 'failed')
  context.b2c.fail.clear()
  context.b2c.codeVersions.push({ id: 'ABC-1234', active: false })
  return context
}

test('review fault 1a: after a deploy that failed before uploading, the name is listed again: a version a person made since is never deployed over', async () => {
  const { b2c, ownership } = await failedThenMadeByHand()
  const before = b2c.runs.length
  await ownership.pick(CART.id)
  await settle()
  const commands = b2c.runs.slice(before).map((run) => run.args.join(' '))
  assert.equal(commands[0], 'code list', 'the sandbox is asked first')
  assert.ok(!commands.some((command) => / ABC-1234( |$)/.test(command)), commands.join(' | '))
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234-2')
  assert.ok(b2c.codeVersions.some((v) => v.id === 'ABC-1234'), 'the person’s version stays')
  assert.ok(!ownership.stuckVersions().includes('ABC-1234') && ownership.pendingCount() === 0, 'and is not queued for deletion')
})

test('review fault 1b: removed after a deploy that failed before uploading, a version a person made since is not deleted', async () => {
  const { b2c, ownership } = await failedThenMadeByHand()
  await ownership.removed(CART.id)
  await settle()
  assert.ok(!b2c.commands().some((command) => command.startsWith('code delete')), b2c.commands().join(' | '))
  assert.ok(b2c.codeVersions.some((v) => v.id === 'ABC-1234'))
  assert.deepEqual([ownership.pendingCount(), ownership.stuckVersions()], [0, []])
})

test('a deploy that failed after it began uploading is ours: kept on its sandbox, and deleted when its workspace is removed', async () => {
  const { b2c, ownership } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  b2c.fail.set('code deploy', 'b2c_failed')
  // The cartridges went up into ABC-1234, then b2c failed.
  b2c.sideEffects.set('code deploy', () => void b2c.codeVersions.push({ id: 'ABC-1234', active: false }))
  await ownership.pick(CART.id)
  await settle()
  b2c.fail.clear()
  b2c.sideEffects.clear()
  // Picked again: its own copy there is deployed over, with no new name.
  await ownership.pick(CART.id)
  await settle()
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234')
  assert.equal(stateOf(ownership), 'watching')
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.removed(CART.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ABC-1234 --force'))
  assert.ok(!b2c.codeVersions.some((v) => v.id === 'ABC-1234'))
})

test('a deploy whose end cannot be told (the list after it fails too) is told by the next list of its sandbox: on removal, deleted if listed, nothing if not', async () => {
  for (const uploaded of [true, false]) {
    const { b2c, ownership, timers } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
    b2c.fail.set('code deploy', 'b2c_failed')
    b2c.sideEffects.set('code deploy', () => {
      if (uploaded) b2c.codeVersions.push(versionAt('ABC-1234', timers.now()))
      b2c.fail.set('code list', 'b2c_timeout')
    })
    await ownership.pick(CART.id)
    await settle()
    b2c.fail.clear()
    await ownership.removed(CART.id)
    await settle()
    assert.equal(b2c.commands().includes('code delete ABC-1234 --force'), uploaded, `uploaded: ${uploaded}`)
    assert.deepEqual(b2c.codeVersions, [], 'nothing left behind, nothing touched')
    assert.deepEqual([ownership.pendingCount(), ownership.stuckVersions()], [0, []])
  }
})

test('round 1’s safety, kept: when a deploy’s end cannot be told, a version a person makes after it is neither deployed over nor deleted', async () => {
  for (const then of ['pick', 'removal'] as const) {
    const { b2c, ownership, timers } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
    // The deploy ran and failed, uploading nothing; the list after it cannot answer.
    b2c.fail.set('code deploy', 'b2c_failed')
    b2c.sideEffects.set('code deploy', () => void b2c.fail.set('code list', 'b2c_timeout'))
    await ownership.pick(CART.id)
    await settle()
    b2c.fail.clear()
    b2c.sideEffects.clear()
    // Later, a person makes the ticket's version by hand.
    timers.time += WEEKS
    b2c.codeVersions.push(versionAt('ABC-1234', timers.now()))
    const before = b2c.runs.length
    if (then === 'pick') {
      await ownership.pick(CART.id)
      await settle()
      assert.equal(ownership.versionOf(CART.id), 'ABC-1234-2')
    } else {
      await ownership.removed(CART.id)
      await settle()
    }
    const after = b2c.runs.slice(before)
    assert.ok(!after.some((run) => / ABC-1234( |$)/.test(run.args.join(' '))), `${then}: ${after.map((run) => run.args.join(' ')).join(' | ')}`)
    assert.ok(b2c.codeVersions.some((v) => v.id === 'ABC-1234'), `${then}: the person’s version stays`)
  }
})

test('a workspace removed while its deploy runs: the copy it began is deleted once a list shows it there', async () => {
  const { b2c, ownership, timers } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  b2c.hold.add('code deploy')
  await ownership.pick(CART.id)
  await settle()
  // The upload created the version before the deploy was cut short.
  b2c.codeVersions.push(versionAt('ABC-1234', timers.now()))
  b2c.hold.clear()
  await ownership.removed(CART.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ABC-1234 --force'), b2c.commands().join(' | '))
  assert.ok(!b2c.codeVersions.some((v) => v.id === 'ABC-1234'))
})

test('review fault 2: a queued copy the sandbox lists in another letter case is deleted, named as the sandbox spells it; while active it waits', async () => {
  const { b2c, ownership } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  // The sandbox lists the version in lower case.
  b2c.onSandbox.set(SANDBOX_HOST.toLowerCase(), b2c.codeVersions.map((v) => (v.id === 'ABC-1234' ? { ...v, id: 'abc-1234' } : v)))
  await ownership.removed(CART.id)
  await settle()
  assert.ok(!b2c.commands().some((command) => command.startsWith('code delete')), 'the active one waits')
  assert.equal(ownership.pendingCount(), 1, 'still queued')
  await ownership.pick(SHOP.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete abc-1234 --force'), b2c.commands().join(' | '))
  assert.ok(!b2c.codeVersions.some((v) => v.id.toLowerCase() === 'abc-1234'))
  assert.equal(ownership.pendingCount(), 0)
})

test('review fault 2: a failed delete of a copy listed in another letter case keeps it queued', async () => {
  const { b2c, ownership, problems } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST.toLowerCase(), b2c.codeVersions.map((v) => (v.id === 'ABC-1234' ? { ...v, id: 'abc-1234' } : v)))
  b2c.fail.set('code delete', 'b2c_timeout')
  await ownership.removed(CART.id)
  await settle()
  assert.equal(ownership.pendingCount(), 1, 'still there: still queued')
  assert.deepEqual(problems.at(-1), { action: 'delete', code: 'b2c_timeout' })
})

test('the deletion pass deletes a queued ticket version under its own name', async () => {
  const { b2c, ownership } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  await ownership.removed(CART.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ABC-1234 --force'))
  assert.equal(ownership.pendingCount(), 0)
})

test('a workspace kept as ws-… whose name is taken on another sandbox takes a name by its project’s settings now: its ticket', async () => {
  const storage = memoryStorage()
  const first = setup({ storage, listed: [CART] })
  await first.ownership.pick(CART.id)
  await settle()
  first.ownership.dispose()
  const b2c = new FakeB2c()
  b2c.sandboxHost = OTHER_SANDBOX
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ws-cart', active: false })
  const second = setup({ storage, b2c, listed: [CART], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await second.ownership.redeploy()
  await settle()
  assert.equal(second.ownership.versionOf(CART.id), 'ABC-1234')
})

test('after an upgrade, a whole deploy kept by an older worker is the workspace’s own there; a deploy that did not end is listed again', async () => {
  const storage = memoryStorage({
    'sandbox.versions': { [SHOP.id]: 'ws-shop', [FIX.id]: 'ws-checkout-fix' },
    'sandbox.deploys': { [SHOP.id]: { at: 1, complete: true, sandbox: `id:${SANDBOX_HOST}` }, [FIX.id]: { at: null, complete: false, sandbox: `id:${SANDBOX_HOST}` } },
    'sandbox.checkedSandboxes': { [SHOP.id]: [`id:${SANDBOX_HOST}`], [FIX.id]: [`id:${SANDBOX_HOST}`] },
    'sandbox.roots': { [SHOP.id]: SHOP.path, [FIX.id]: FIX.path }
  })
  const b2c = new FakeB2c()
  b2c.codeVersions = [
    { id: 'ws-shop', active: true },
    { id: 'ws-checkout-fix', active: false }
  ]
  const { ownership } = setup({ storage, b2c })
  await ownership.restore()
  await ownership.pick(SHOP.id)
  await settle()
  assert.equal(ownership.versionOf(SHOP.id), 'ws-shop', 'deployed over: its own')
  await ownership.pick(FIX.id)
  await settle()
  assert.equal(ownership.versionOf(FIX.id), 'ws-checkout-fix-2', 'a name merely checked once proves nothing')
  assert.ok(b2c.codeVersions.some((v) => v.id === 'ws-checkout-fix'))
  assert.equal(ownership.pendingCount(), 0, 'and is not queued')
})

test('one rule for names: the active refusal, the deploy and the watcher name a copy as the sandbox spells it', async () => {
  const refused = (detail: string) => Object.assign(new Error('b2c_failed'), { code: 'b2c_failed', detail })
  assert.ok(isActiveRefusal(refused(activeRefusal('abc-1234')), 'ABC-1234'), 'the same version in another letter case')
  assert.ok(!isActiveRefusal(refused(activeRefusal('abc-12345')), 'ABC-1234'))

  const { b2c, ownership } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  await ownership.pick(SHOP.id)
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST.toLowerCase(), b2c.codeVersions.map((v) => (v.id === 'ABC-1234' ? { ...v, id: 'abc-1234' } : v)))
  const before = b2c.runs.length
  await ownership.pick(CART.id)
  await settle()
  assert.deepEqual(b2c.runs.slice(before).map((run) => run.args.join(' ')), ['code list', 'code deploy --code-version abc-1234 --activate', 'code watch --code-version abc-1234'])
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234', 'the workspace keeps its own spelling')
})

test('a deploy cut short by dispose starts no list after it', async () => {
  const { b2c, ownership } = setup({ listed: [CART], ticketKeys: ['ABC'] })
  b2c.hold.add('code deploy')
  await ownership.pick(CART.id)
  await settle()
  const before = b2c.runs.length
  ownership.dispose()
  await settle()
  assert.equal(b2c.runs.length, before)
})

// ---------------------------------------------------------------------------------------------
// Second review: a deploy that began after a free list, cut by a restart or with no list to tell
// after it, is still the workspace's own when its sandbox lists the name; and the reload and a
// restored watcher name the copy as the sandbox spells it.

test('review round 2, P1: a first deploy that uploaded and was cut by a restart keeps its name: the next deploy goes over its own copy', async () => {
  const storage = memoryStorage()
  const first = setup({ storage, listed: [CART], ticketKeys: ['ABC'] })
  first.b2c.hold.add('code deploy')
  await first.ownership.pick(CART.id)
  await settle()
  // The upload made the version, then the worker stopped.
  first.b2c.codeVersions.push(versionAt('ABC-1234', first.timers.now()))
  first.ownership.dispose()
  await settle()
  const b2c = first.b2c
  b2c.hold.clear()
  const second = setup({ storage, b2c, listed: [CART], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await second.ownership.redeploy()
  await settle()
  assert.equal(second.ownership.versionOf(CART.id), 'ABC-1234', 'not renamed')
  assert.ok(b2c.commands().includes('code deploy --code-version ABC-1234 --activate'), b2c.commands().join(' | '))
  assert.deepEqual(
    b2c.codeVersions.map((v) => v.id),
    ['ABC-1234'],
    'nothing left behind'
  )
})

test('review round 2, P2: deploys that upload and fail with no list to tell after them never rename the workspace', async () => {
  const { b2c, ownership, timers } = setup({ listed: [CART], ticketKeys: ['ABC'] })
  b2c.fail.set('code deploy', 'b2c_failed')
  b2c.sideEffects.set('code deploy', (args) => {
    const name = args[args.indexOf('--code-version') + 1]
    if (!b2c.codeVersions.some((v) => v.id === name)) b2c.codeVersions.push(versionAt(name, timers.now()))
    b2c.fail.set('code list', 'b2c_timeout')
  })
  for (let pick = 0; pick < 3; pick++) {
    await ownership.pick(CART.id)
    await settle()
    b2c.fail.delete('code list')
    assert.equal(ownership.versionOf(CART.id), 'ABC-1234', `pick ${pick + 1}`)
  }
  b2c.fail.clear()
  b2c.sideEffects.clear()
  await ownership.pick(CART.id)
  await settle()
  assert.equal(stateOf(ownership), 'watching')
  assert.deepEqual(
    b2c.codeVersions.map((v) => v.id),
    ['ABC-1234']
  )
})

test('review round 2: removed after a deploy cut by a restart, its copy is deleted when its sandbox lists it', async () => {
  const storage = memoryStorage()
  const first = setup({ storage, listed: [CART, SHOP], ticketKeys: ['ABC'] })
  first.b2c.hold.add('code deploy')
  await first.ownership.pick(CART.id)
  await settle()
  first.b2c.codeVersions.push(versionAt('ABC-1234', first.timers.now()))
  first.ownership.dispose()
  await settle()
  const b2c = first.b2c
  b2c.hold.clear()
  const second = setup({ storage, b2c, listed: [CART, SHOP], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await second.ownership.removed(CART.id)
  await settle()
  assert.ok(b2c.commands().includes('code delete ABC-1234 --force'), b2c.commands().join(' | '))
  assert.deepEqual(b2c.codeVersions, [])
  assert.equal(second.ownership.pendingCount(), 0)
})

test('review round 2: a deploy cut on one sandbox proves nothing on another: there a listed name is a person’s', async () => {
  const storage = memoryStorage()
  const first = setup({ storage, listed: [CART], ticketKeys: ['ABC'] })
  first.b2c.hold.add('code deploy')
  await first.ownership.pick(CART.id)
  await settle()
  first.ownership.dispose()
  await settle()
  const b2c = first.b2c
  b2c.hold.clear()
  b2c.versionsOn(OTHER_SANDBOX).push({ id: 'ABC-1234', active: false })
  b2c.changeSandbox(OTHER_SANDBOX)
  const second = setup({ storage, b2c, listed: [CART], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await second.ownership.redeploy()
  await settle()
  assert.equal(second.ownership.versionOf(CART.id), 'ABC-1234-2')
  assert.ok(!b2c.runs.some((run) => run.host === OTHER_SANDBOX && / ABC-1234( |$)/.test(run.args.join(' '))), 'the person’s version is never touched')
  assert.ok(b2c.versionsOn(OTHER_SANDBOX).some((v) => v.id === 'ABC-1234'))
})

test('review round 2: the mark of a deploy is cleared once it lands', async () => {
  const { storage, ownership } = setup({ listed: [CART], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  assert.deepEqual(storage.data.get('sandbox.begunDeploys') ?? {}, {})
})

test('review round 2 nit: the reload and a watcher restored after a restart name the copy as the sandbox spells it', async () => {
  const storage = memoryStorage()
  const { b2c, ownership } = setup({ storage, listed: [CART], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  b2c.onSandbox.set(SANDBOX_HOST.toLowerCase(), b2c.codeVersions.map((v) => (v.id === 'ABC-1234' ? { ...v, id: 'abc-1234' } : v)))
  await ownership.redeploy()
  await settle()
  await ownership.reload()
  await settle()
  assert.ok(b2c.commands().includes('code activate abc-1234 --reload'), b2c.commands().join(' | '))
  ownership.dispose()
  const again = new FakeB2c()
  again.codeVersions = [{ id: 'abc-1234', active: true }]
  const second = setup({ storage, b2c: again, listed: [CART], ticketKeys: ['ABC'] })
  await second.ownership.restore()
  await settle()
  assert.deepEqual(again.commands(), ['code watch --code-version abc-1234'])
  assert.equal(second.ownership.current()?.codeVersion, 'ABC-1234', 'the workspace keeps its own spelling')
})

// ---------------------------------------------------------------------------------------------
// Third review: a deploy that never started a process leaves no mark; a mark claims a listed copy
// only when its time falls while its deploy could have run; the writes of the marks are chained.

/** A version as the sandbox lists one modified at `at` (the fake clock's milliseconds). */
function versionAt(id: string, at: number) {
  return { id, active: false, lastModificationTime: new Date(at).toISOString() }
}

const WEEKS = 21 * 24 * 60 * 60_000

test('review round 3, R-C: a deploy the runner refused before starting b2c leaves no mark: a version a person makes later is never claimed', async () => {
  for (const refusal of ['b2c_not_found', 'cwd_not_found', 'sandbox_changed']) {
    const { b2c, ownership, timers } = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
    // Right after the name's list shows it free, everything is refused before a process starts:
    // the list of the deploy, the deploy, and the list after it.
    b2c.after.set('code list', () => {
      b2c.after.clear()
      if (refusal === 'sandbox_changed') b2c.sandboxHost = OTHER_SANDBOX
      else {
        b2c.refuse.set('code list', refusal)
        b2c.refuse.set('code deploy', refusal)
      }
    })
    await ownership.pick(CART.id)
    await settle()
    assert.equal(stateOf(ownership), 'failed', refusal)
    b2c.refuse.clear()
    b2c.sandboxHost = SANDBOX_HOST
    // A person makes the ticket's version by hand, at once.
    b2c.versionsOn(SANDBOX_HOST).push(versionAt('ABC-1234', timers.now()))
    const before = b2c.runs.length
    await ownership.pick(CART.id)
    await settle()
    assert.equal(ownership.versionOf(CART.id), 'ABC-1234-2', refusal)
    assert.ok(!b2c.runs.slice(before).some((run) => / ABC-1234( |$)/.test(run.args.join(' '))), `${refusal}: never deployed over`)
    await ownership.pick(SHOP.id)
    await settle()
    await ownership.removed(CART.id)
    await settle()
    assert.ok(b2c.versionsOn(SANDBOX_HOST).some((v) => v.id === 'ABC-1234'), `${refusal}: never deleted`)
  }
})

/** Cart deploying on the first sandbox when the person chooses the other one: the list after it cannot answer there. */
async function cutBySwitch() {
  const context = setup({ listed: [CART, SHOP], ticketKeys: ['ABC'] })
  const { b2c, ownership, timers } = context
  b2c.hold.add('code deploy')
  await ownership.pick(CART.id)
  await settle()
  b2c.hold.clear()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  // Weeks on the other sandbox; meanwhile a person makes the ticket's version on the first one.
  timers.time += WEEKS
  b2c.versionsOn(SANDBOX_HOST).push(versionAt('ABC-1234', timers.now()))
  return context
}

test('review round 3, R-D: a mark kept across a sandbox switch never claims a version made long after its deploy', async () => {
  const { b2c, ownership } = await cutBySwitch()
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  const before = b2c.runs.length
  await ownership.pick(CART.id)
  await settle()
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234-2')
  assert.ok(!b2c.runs.slice(before).some((run) => / ABC-1234( |$)/.test(run.args.join(' '))))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((v) => v.id === 'ABC-1234' && !v.active), 'the person’s version is untouched')
})

test('review round 3, R-E: removed on another sandbox, the marked copy is not deleted when the version there was made long after its deploy', async () => {
  const { b2c, ownership } = await cutBySwitch()
  await ownership.removed(CART.id)
  await settle()
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await settle()
  assert.ok(!b2c.commands().some((command) => command.startsWith('code delete')), b2c.commands().join(' | '))
  assert.ok(b2c.versionsOn(SANDBOX_HOST).some((v) => v.id === 'ABC-1234'))
  assert.deepEqual([ownership.pendingCount(), ownership.stuckVersions()], [0, []], 'and it leaves the queue')
})

test('review round 3: a copy the cut deploy made while it could run is still its own, on its sandbox chosen again', async () => {
  const { b2c, ownership, timers } = setup({ listed: [CART], ticketKeys: ['ABC'] })
  b2c.hold.add('code deploy')
  await ownership.pick(CART.id)
  await settle()
  b2c.versionsOn(SANDBOX_HOST).push(versionAt('ABC-1234', timers.now()))
  b2c.hold.clear()
  b2c.changeSandbox(OTHER_SANDBOX)
  await ownership.sandboxChanged()
  await settle()
  timers.time += WEEKS
  b2c.changeSandbox(SANDBOX_HOST)
  await ownership.sandboxChanged()
  await ownership.pick(CART.id)
  await settle()
  assert.equal(ownership.versionOf(CART.id), 'ABC-1234')
  assert.ok(b2c.commands().some((command) => command.startsWith('code deploy --code-version ABC-1234')))
})

test('review round 3: the writes of the marks are chained: a mark cleared soon after it was set is never stored back', async () => {
  const data = new Map<string, JsonValue>()
  let release: () => void = () => {}
  let held = false
  const storage = {
    data,
    source: {
      get: async (key: string) => data.get(key) ?? null,
      set: async (key: string, value: JsonValue) => {
        // The first write of the marks is slow to land.
        if (key === 'sandbox.begunDeploys' && !held) {
          held = true
          await new Promise<void>((resolve) => (release = resolve))
        }
        data.set(key, value)
      },
      delete: async (key: string) => void data.delete(key),
      keys: async () => [...data.keys()]
    }
  }
  const { ownership, timers } = setup({ storage: storage as ReturnType<typeof memoryStorage>, listed: [CART], ticketKeys: ['ABC'] })
  await ownership.pick(CART.id)
  await settle()
  // The mark's write takes longer than its bound: the deploy fails before anything goes up, and its
  // mark is cleared at once.
  await timers.advance(HOST_TIMEOUT_MS + 1)
  await settle()
  release()
  await settle()
  assert.deepEqual(data.get('sandbox.begunDeploys') ?? {}, {})
})
