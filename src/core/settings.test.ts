import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import type { JsonValue } from 'orca'
import {
  B2C_PATH_KEY,
  checkSetting,
  coerceValues,
  createSettings,
  createSettingsScope,
  DEFAULT_SETTINGS,
  ERRORS_INTERVALS,
  folderScope,
  fromHome,
  LOG_FILES,
  PROJECT_SETTING_KEYS,
  PROJECTS_KEY,
  retryDelay,
  SETTINGS_RETRY_MAX_MS,
  SETTINGS_RETRY_MS,
  projectScope,
  toHome,
  type Located,
  type SettingKey
} from './settings'

/** Core's storage in memory, and what it holds. */
function memoryStore(initial: Record<string, JsonValue> = {}) {
  const data = new Map<string, JsonValue>(Object.entries(initial))
  return {
    data,
    store: {
      get: async <T extends JsonValue>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
      set: async (key: string, value: JsonValue) => void data.set(key, value),
      delete: async (key: string) => void data.delete(key)
    }
  }
}

/** Settings over a scope that can move, as the workspace worked on does. */
function over(initial: Record<string, JsonValue> = {}, scope: string | null = projectScope('p-shop')) {
  const memory = memoryStore(initial)
  const where = { scope }
  const settings = createSettings({ store: memory.store, scope: async () => ({ scope: where.scope, sure: true }) })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  return { settings, where, heard, data: memory.data }
}

test('the manifest declares no setting: the values are the plugin’s own', () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
  for (const path of ['../manifest.base.json', '../../orca-plugin.json', '../pieces/engine/manifest.json', '../pieces/errors/manifest.json', '../pieces/sandbox/manifest.json']) {
    assert.equal(read(path).contributes?.settings, undefined, path)
  }
  // The access list keeps `settings:own`: dropping it would be a change of that list.
  assert.ok(read('../manifest.base.json').capabilities.some((capability: { kind: string }) => capability.kind === 'settings:own'))
})

test('a project with nothing kept reads the defaults, today’s', async () => {
  const { settings } = over()
  assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS })
  assert.deepEqual(DEFAULT_SETTINGS, {
    b2cPath: 'b2c',
    developmentSuffix: '-dev',
    stagingSuffix: '-stg',
    productionSuffix: '-prd',
    readMetadataRef: true,
    metadataRef: 'origin/data/metadata',
    errorsInterval: 0,
    errorsFilter: ['error', 'customerror']
  })
  assert.deepEqual(await settings.suffixes(), { development: '-dev', staging: '-stg', production: '-prd' })
  assert.equal(await settings.b2cPath(), 'b2c')
})

test('each value is read per project, with its default for the others', async () => {
  for (const [key, value] of [
    ['developmentSuffix', '.d'],
    ['stagingSuffix', '_stg'],
    ['productionSuffix', ''],
    ['readMetadataRef', false],
    ['metadataRef', 'origin/main'],
    ['errorsInterval', 15],
    ['errorsFilter', ['customerror', 'custom-']]
  ] as const) {
    const { settings } = over({ [PROJECTS_KEY]: { [projectScope('p-shop')]: { [key]: value as JsonValue } } })
    assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS, [key]: value }, key)
  }
})

test('two projects keep their own values; the b2c path is the machine’s', async () => {
  const { settings, where, data } = over()
  await settings.set('stagingSuffix', 'shop-')
  await settings.set('errorsInterval', 5)
  await settings.set('b2cPath', 'C:\\tools\\b2c.cmd')
  where.scope = projectScope('p-outlet')
  assert.equal((await settings.read()).stagingSuffix, '-stg', 'another project reads its defaults')
  await settings.set('stagingSuffix', 'outlet-')
  assert.equal(await settings.b2cPath(), 'C:\\tools\\b2c.cmd', 'one b2c for the machine')
  where.scope = projectScope('p-shop')
  const shop = await settings.read()
  assert.equal(shop.stagingSuffix, 'shop-')
  assert.equal(shop.errorsInterval, 5)
  assert.deepEqual(data.get(PROJECTS_KEY), { 'project:p-shop': { stagingSuffix: 'shop-', errorsInterval: 5 }, 'project:p-outlet': { stagingSuffix: 'outlet-' } })
  assert.equal(data.get(B2C_PATH_KEY), 'C:\\tools\\b2c.cmd')
  // Emptied, the b2c path is none again: `b2c` on PATH.
  await settings.set('b2cPath', '  ')
  assert.equal(await settings.b2cPath(), 'b2c')
  assert.equal(data.has(B2C_PATH_KEY), false)
})

test('a value a setting does not take is refused with its own code, and nothing is kept', async () => {
  const { settings, data, heard } = over()
  const refusals: [string, unknown, string][] = [
    ['developmentSuffix', '-dev ops', 'suffix_invalid'],
    ['stagingSuffix', '-stg"', 'suffix_invalid'],
    ['productionSuffix', 'x'.repeat(17), 'suffix_invalid'],
    ['productionSuffix', 7, 'suffix_invalid'],
    ['metadataRef', '', 'ref_invalid'],
    ['metadataRef', '-x', 'ref_invalid'],
    ['metadataRef', 'origin/a..b', 'ref_invalid'],
    ['metadataRef', 'HEAD@{1}', 'ref_invalid'],
    ['metadataRef', 'origin/a b', 'ref_invalid'],
    ['errorsInterval', 10, 'interval_invalid'],
    ['errorsInterval', '5', 'interval_invalid'],
    ['errorsFilter', [], 'log_files_invalid'],
    ['errorsFilter', ['warn'], 'log_files_invalid'],
    ['errorsFilter', 'error,customerror', 'log_files_invalid'],
    ['readMetadataRef', 'yes', 'setting_invalid'],
    ['b2cPath', 'C:\\tools\\b2c\n.cmd', 'b2c_path_invalid'],
    ['b2cPath', 'x'.repeat(1025), 'b2c_path_invalid'],
    ['configFile', 'dw.json', 'setting_unknown'],
    ['cartridgePath', 'app_a', 'setting_unknown']
  ]
  for (const [key, value, code] of refusals) {
    const message = `${key} ${JSON.stringify(value)}`
    await assert.rejects(settings.set(key, value), (error: unknown) => {
      assert.equal((error as { code?: string }).code, code, message)
      return true
    })
  }
  assert.equal(data.size, 0)
  assert.deepEqual(heard, [])
  assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS })
})

test('a value is kept as the setting takes it: trimmed, the log files in their order and once', () => {
  assert.deepEqual(checkSetting('stagingSuffix', '  _qa '), { ok: true, value: '_qa' })
  assert.deepEqual(checkSetting('errorsFilter', ['custom-', 'error', 'custom-']), { ok: true, value: ['error', 'custom-'] })
  assert.deepEqual(checkSetting('developmentSuffix', ''), { ok: true, value: '' }, 'an empty suffix turns the environment off, as before')
  for (const minutes of ERRORS_INTERVALS) assert.deepEqual(checkSetting('errorsInterval', minutes), { ok: true, value: minutes })
  for (const file of LOG_FILES) assert.ok(checkSetting('errorsFilter', [file]).ok, file)
  // The service framework's logs are offered, last; a file of another level never is.
  assert.deepEqual(LOG_FILES, ['error', 'customerror', 'fatal', 'customfatal', 'custom-', 'service-'])
  assert.deepEqual(checkSetting('errorsFilter', ['service-', 'error']), { ok: true, value: ['error', 'service-'] })
  for (const file of ['warn', 'info', 'debug', 'service']) assert.deepEqual(checkSetting('errorsFilter', [file]), { ok: false, code: 'log_files_invalid' }, file)
  // What a stored value cannot be is read as the default.
  assert.deepEqual(coerceValues({ stagingSuffix: 'a b', errorsInterval: 7, metadataRef: 3, readMetadataRef: false }), { ...coerceValues(null), readMetadataRef: false })
  assert.deepEqual(PROJECT_SETTING_KEYS.slice().sort(), Object.keys(DEFAULT_SETTINGS).filter((key) => key !== 'b2cPath').sort())
})

test('a code version prefix or ticket keys an earlier version kept are never read: no setting names a code version', async () => {
  // As an earlier version of the plugin left a project's values in storage.
  const kept = { codeVersionPrefix: 'shop_', ticketKeys: ['ABC'], errorsInterval: 15 }
  const { settings, data } = over({ [PROJECTS_KEY]: { [projectScope('p-shop')]: kept } })
  const values = await settings.read()
  assert.deepEqual(values, { ...DEFAULT_SETTINGS, errorsInterval: 15 }, 'the others are read; those two are no value at all')
  assert.ok(!('codeVersionPrefix' in values) && !('ticketKeys' in values))
  // Setting another value keeps working, and writes nothing of them anew.
  await settings.set('errorsInterval', 30)
  assert.equal((await settings.read()).errorsInterval, 30)
  assert.deepEqual(data.get(PROJECTS_KEY), { [projectScope('p-shop')]: { ...kept, errorsInterval: 30 } })
  // Neither can be set any more.
  for (const [key, value] of [
    ['codeVersionPrefix', 'dev_'],
    ['ticketKeys', 'ABC']
  ] as const) {
    assert.deepEqual(checkSetting(key, value), { ok: false, code: 'setting_unknown' })
    await assert.rejects(settings.set(key, value), (error: unknown) => (error as { code?: string }).code === 'setting_unknown')
  }
})

test('a change is told once per key, set or another project taken', async () => {
  const { settings, where, heard } = over()
  await settings.refresh()
  await settings.set('errorsInterval', 30)
  assert.deepEqual(heard, ['errorsInterval'])
  // The same value again changes nothing and tells nothing.
  assert.equal(await settings.set('errorsInterval', 30), false)
  assert.deepEqual(heard, ['errorsInterval'])
  await settings.set('b2cPath', '/opt/b2c/bin/b2c')
  assert.deepEqual(heard, ['errorsInterval', 'b2cPath'])
  heard.length = 0
  // Another project: each of its values that differs is told, the machine's b2c path is not.
  where.scope = projectScope('p-outlet')
  await settings.refresh()
  assert.deepEqual(heard, ['errorsInterval'])
  heard.length = 0
  await settings.refresh()
  assert.deepEqual(heard, [], 'nothing moved, nothing told')
})

test('a workspace with no project keeps its values under its configuration file’s folder', async () => {
  const located: Record<string, Located> = {
    shop: { kind: 'project', projectId: 'p-shop', workspaceId: 'shop', root: 'C:\\work\\shop' },
    folder: { kind: 'folder', root: 'C:\\Work\\Loose\\', workspaceId: 'folder' },
    bare: { kind: 'folder', root: 'C:\\work\\bare', workspaceId: 'bare' },
    remote: { kind: 'nowhere', workspaceId: 'remote' }
  }
  let active: string | null = 'shop'
  const scope = createSettingsScope({
    locate: async () => (active ? located[active] : { kind: 'none' }),
    configFolder: async (root) => (root.includes('Loose') ? root : null),
    platform: 'win32'
  })
  assert.deepEqual(await scope(), { scope: 'project:p-shop', sure: true })
  active = 'folder'
  assert.deepEqual(await scope(), { scope: 'folder:c:/work/loose', sure: true }, 'the folder, compared as the sandbox choice compares it')
  assert.equal(folderScope('/home/me/Loose/', 'linux'), 'folder:/home/me/Loose')
  active = 'bare'
  assert.deepEqual(await scope(), { scope: null, sure: true }, 'no project and no dw.json: nowhere')
  active = 'remote'
  assert.deepEqual(await scope(), { scope: null, sure: true }, 'a remote folder is never read')
  active = null
  assert.deepEqual(await scope(), { scope: null, sure: true })
  assert.deepEqual(await scope({ configRoot: null }), { scope: null, sure: true }, 'no folder named: nowhere')

  // Nowhere: the defaults are read and a project's value cannot be set; the b2c path still can.
  const { settings } = over({}, null)
  assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS })
  await assert.rejects(settings.set('stagingSuffix', 'dev_'), (error: unknown) => (error as { code?: string }).code === 'settings_no_project')
  await settings.set('b2cPath', 'b2c-next')
  assert.equal(await settings.b2cPath(), 'b2c-next')
  assert.equal((await settings.state()).scope, null)
})

test('review fault 1: a failed, cut or silent list never moves a project to another scope: the last one told is kept, nothing is told, nothing is written', async () => {
  let located: Located | 'throw' = { kind: 'project', projectId: 'p-shop', workspaceId: 'w-shop', root: 'C:\\work\\shop' }
  const memory = memoryStore({ [PROJECTS_KEY]: { 'project:p-shop': { stagingSuffix: 'shop_', developmentSuffix: '_qa' } } })
  const settings = createSettings({
    store: memory.store,
    scope: createSettingsScope({
      locate: async () => {
        if (located === 'throw') throw new Error('workspace.list failed')
        return located
      },
      // The folder the probe of the review found: a fall back to it is the fault.
      configFolder: async (root) => root,
      platform: 'win32'
    })
  })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  assert.equal((await settings.read()).stagingSuffix, 'shop_')
  for (const failure of ['throw', { kind: 'unknown' }] as const) {
    located = failure
    const values = await settings.read()
    assert.deepEqual([values.stagingSuffix, values.developmentSuffix], ['shop_', '_qa'], `the project's values, not the defaults (${JSON.stringify(failure)})`)
    assert.deepEqual(await settings.suffixes({ configRoot: 'C:\\work\\shop' }), { development: '_qa', staging: 'shop_', production: '-prd' }, 'its folder too')
    const state = await settings.state()
    assert.deepEqual([state.scope, state.sure, state.token], ['project:p-shop', false, null])
    await assert.rejects(settings.set('stagingSuffix', 'typed_'), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
  }
  assert.deepEqual(heard, [], 'no change was told')
  assert.deepEqual(memory.data.get(PROJECTS_KEY), { 'project:p-shop': { stagingSuffix: 'shop_', developmentSuffix: '_qa' } }, 'nothing kept under another key')

  // Never told at all: the read is refused rather than answered with the defaults.
  const fresh = createSettings({ store: memoryStore().store, scope: createSettingsScope({ locate: async () => ({ kind: 'unknown' }), configFolder: async () => null, platform: 'linux' }) })
  await assert.rejects(fresh.read(), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
  await assert.rejects(fresh.read({ workspaceId: 'w-any' }), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
  assert.equal((await fresh.state()).unknown, true)
})

test('review fault 3: a write carries the token of the scope the view showed, and is refused for another', async () => {
  const { settings, where, data } = over()
  const shown = await settings.state()
  assert.equal(typeof shown.token, 'string')
  await settings.set('stagingSuffix', 'shop_', { token: shown.token as string })
  where.scope = projectScope('p-outlet')
  await assert.rejects(settings.set('stagingSuffix', 'late_', { token: shown.token as string }), (error: unknown) => (error as { code?: string }).code === 'settings_scope_changed')
  assert.deepEqual(data.get(PROJECTS_KEY), { 'project:p-shop': { stagingSuffix: 'shop_' } }, 'nothing written to the other project')
  const now = await settings.state()
  assert.notEqual(now.token, shown.token)
  await settings.set('stagingSuffix', 'outlet_', { token: now.token as string })
  assert.equal((await settings.read()).stagingSuffix, 'outlet_')
})

test('review fault 2: a read for a folder or a workspace takes that project’s values, whatever project is worked on', async () => {
  const memory = memoryStore({ [PROJECTS_KEY]: { 'project:p-shop': { developmentSuffix: '_shop' }, 'project:p-outlet': { developmentSuffix: '_outlet' } } })
  const settings = createSettings({
    store: memory.store,
    scope: createSettingsScope({
      locate: async (target) => {
        if (target.configRoot === '/work/shop' || target.workspaceId === 'w-shop') return { kind: 'project', projectId: 'p-shop' }
        return { kind: 'project', projectId: 'p-outlet', workspaceId: 'w-outlet', root: '/work/outlet' }
      },
      configFolder: async () => null,
      platform: 'linux'
    })
  })
  assert.equal((await settings.suffixes()).development, '_outlet', 'the project worked on')
  assert.equal((await settings.suffixes({ configRoot: '/work/shop' })).development, '_shop', 'the folder named')
  assert.equal((await settings.read({ workspaceId: 'w-shop' })).developmentSuffix, '_shop', 'the workspace named')
})

test('the setup view shows the b2c path with the home folder as ~, and takes ~ back', () => {
  assert.equal(toHome('C:\\Users\\Ana\\tools\\b2c.cmd', 'C:\\Users\\Ana', 'win32'), '~\\tools\\b2c.cmd')
  assert.equal(toHome('c:\\users\\ana\\b2c.cmd', 'C:\\Users\\Ana\\', 'win32'), '~\\b2c.cmd', 'letter case is one on Windows')
  assert.equal(toHome('/home/ana/bin/b2c', '/home/ana', 'linux'), '~/bin/b2c')
  assert.equal(toHome('/home/anabel/b2c', '/home/ana', 'linux'), '/home/anabel/b2c', 'only the whole folder')
  assert.equal(toHome('/Home/ana/b2c', '/home/ana', 'linux'), '/Home/ana/b2c')
  assert.equal(toHome('', '/home/ana', 'linux'), '')
  assert.equal(fromHome('~/bin/b2c', '/home/ana/'), '/home/ana/bin/b2c')
  assert.equal(fromHome('~\\tools\\b2c.cmd', 'C:\\Users\\Ana'), 'C:\\Users\\Ana\\tools\\b2c.cmd')
  assert.equal(fromHome('~', '/home/ana'), '/home/ana')
  assert.equal(fromHome('~ana/b2c', '/home/ana'), '~ana/b2c', 'another user’s folder is not expanded')
  assert.equal(fromHome('b2c', '/home/ana'), 'b2c')
})

test('review round 2: a project first told after a refused read is told to every reader, once, whichever comes first', async () => {
  const memory = memoryStore({ [PROJECTS_KEY]: { 'project:p-shop': { errorsInterval: 15 } } })
  let known = false
  const timers: { run: () => void; ms: number; cleared: boolean }[] = []
  const settings = createSettings({
    store: memory.store,
    scope: async (target = {}) => (known || target.configRoot === '/work/other' ? { scope: 'project:p-shop', sure: true } : null),
    retry: {
      ms: SETTINGS_RETRY_MS,
      setTimer: (run, ms) => {
        const timer = { run, ms, cleared: false }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true)
    }
  })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  // A reader started while Orca could not say: refused, and asked again later.
  await assert.rejects(settings.read(), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
  assert.deepEqual(timers.map((timer) => timer.ms), [SETTINGS_RETRY_MS])
  // Orca answers again: the retry reads the project worked on and tells every key, once.
  known = true
  timers[0].run()
  for (let i = 0; i < 20 && heard.length === 0; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(heard.slice().sort(), Object.keys(DEFAULT_SETTINGS).sort())
  assert.equal(timers.length, 1, 'no retry once told')
  heard.length = 0
  await settings.refresh()
  assert.deepEqual(heard, [], 'once')
  // Orca cannot say again after it was told: nothing more is told, and nothing asked again.
  known = false
  await assert.rejects(settings.read())
  assert.deepEqual([heard, timers.length], [[], 1])
  settings.dispose()
})

test('review round 2: a good answer for another target reads the project worked on, never told yet', async () => {
  let known = false
  const settings = createSettings({ store: memoryStore().store, scope: async (target = {}) => (known || target.configRoot ? { scope: 'project:p-shop', sure: true } : null) })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  await assert.rejects(settings.read())
  known = true
  // The runner reads a folder: Orca answers again, so the project worked on is read and told.
  await settings.suffixes({ configRoot: '/work/shop' })
  for (let i = 0; i < 20 && heard.length === 0; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(heard.length, Object.keys(DEFAULT_SETTINGS).length)
})

test('the retry backs off while Orca cannot say: 5 s, 10 s, 20 s… up to every 5 minutes, never stopping; told, it stops and starts again from 5 s', async () => {
  const memory = memoryStore({ [PROJECTS_KEY]: { 'project:p-shop': { errorsInterval: 15 } } })
  let known = false
  // A fake clock: each timer runs when the clock reaches its time.
  let clock = 0
  const timers: { run: () => void; at: number; ms: number; cleared: boolean }[] = []
  const settings = createSettings({
    store: memory.store,
    scope: async () => (known ? { scope: 'project:p-shop', sure: true } : null),
    retry: {
      ms: SETTINGS_RETRY_MS,
      maxMs: SETTINGS_RETRY_MAX_MS,
      setTimer: (run, ms) => {
        const timer = { run, at: clock + ms, ms, cleared: false }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true)
    }
  })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  /** Moves the clock to the next timer and runs it; answers the time it ran at. */
  const next = async (): Promise<number> => {
    const live = timers.filter((timer) => !timer.cleared && timer.at >= clock)
    assert.equal(live.length, 1, 'one retry armed at a time')
    clock = live[0].at
    live[0].cleared = true
    live[0].run()
    await settle()
    return clock
  }
  await assert.rejects(settings.read(), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
  // Other reads refused meanwhile arm nothing more, nor speed it up.
  await assert.rejects(settings.read())
  const ran: number[] = []
  for (let i = 0; i < 10; i++) ran.push(await next())
  const second = 1_000
  assert.deepEqual(
    timers.map((timer) => timer.ms / second),
    [5, 10, 20, 40, 80, 160, 300, 300, 300, 300, 300],
    'each retry twice as long as the one before, then every 5 minutes, and still armed'
  )
  assert.deepEqual(ran.map((at) => at / second), [5, 15, 35, 75, 155, 315, 615, 915, 1215, 1515])
  // Orca answers: the next retry tells every key, once, and no retry is left.
  known = true
  await next()
  assert.deepEqual(heard.slice().sort(), Object.keys(DEFAULT_SETTINGS).sort())
  assert.equal(timers.filter((timer) => !timer.cleared).length, 0, 'told: nothing asked again')
  settings.dispose()
  // The schedule as a function: from `ms`, doubled, at most `maxMs`.
  assert.deepEqual([0, 1, 2, 6, 7, 50, 2000].map((attempt) => retryDelay(attempt, 5_000, 300_000)), [5_000, 10_000, 20_000, 300_000, 300_000, 300_000, 300_000])
})

test('a focus change asks at once whatever the retry’s pace, and a good answer stops the retry', async () => {
  let known = false
  const timers: { run: () => void; ms: number; cleared: boolean }[] = []
  const settings = createSettings({
    store: memoryStore().store,
    scope: async () => (known ? { scope: 'project:p-shop', sure: true } : null),
    retry: {
      ms: SETTINGS_RETRY_MS,
      maxMs: SETTINGS_RETRY_MAX_MS,
      setTimer: (run, ms) => {
        const timer = { run, ms, cleared: false }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true)
    }
  })
  const heard: SettingKey[] = []
  settings.onDidChange((key) => heard.push(key))
  await settings.refresh()
  for (let i = 0; i < 5; i++) {
    const timer = timers.filter((each) => !each.cleared).at(-1)
    if (!timer) break
    timer.cleared = true
    timer.run()
    for (let j = 0; j < 20; j++) await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(timers.at(-1)?.ms, 160_000, 'slowed down')
  // The worker's `workspaceMoved` on a focus change: `refresh()`, at once.
  known = true
  await settings.refresh()
  assert.deepEqual(heard.slice().sort(), Object.keys(DEFAULT_SETTINGS).sort(), 'told every key, once')
  assert.ok(timers.every((timer) => timer.cleared), 'the retry armed is let go')
  settings.dispose()
})
