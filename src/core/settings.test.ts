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
  projectScope,
  toHome,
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
  const settings = createSettings({ store: memory.store, scope: async () => where.scope })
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
    errorsFilter: ['error', 'customerror'],
    codeVersionPrefix: 'ws-'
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
    ['errorsFilter', ['customerror', 'custom-']],
    ['codeVersionPrefix', 'dev_']
  ] as const) {
    const { settings } = over({ [PROJECTS_KEY]: { [projectScope('p-shop')]: { [key]: value as JsonValue } } })
    assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS, [key]: value }, key)
  }
})

test('two projects keep their own values; the b2c path is the machine’s', async () => {
  const { settings, where, data } = over()
  await settings.set('codeVersionPrefix', 'shop-')
  await settings.set('errorsInterval', 5)
  await settings.set('b2cPath', 'C:\\tools\\b2c.cmd')
  where.scope = projectScope('p-outlet')
  assert.equal((await settings.read()).codeVersionPrefix, 'ws-', 'another project reads its defaults')
  await settings.set('codeVersionPrefix', 'outlet-')
  assert.equal(await settings.b2cPath(), 'C:\\tools\\b2c.cmd', 'one b2c for the machine')
  where.scope = projectScope('p-shop')
  const shop = await settings.read()
  assert.equal(shop.codeVersionPrefix, 'shop-')
  assert.equal(shop.errorsInterval, 5)
  assert.deepEqual(data.get(PROJECTS_KEY), { 'project:p-shop': { codeVersionPrefix: 'shop-', errorsInterval: 5 }, 'project:p-outlet': { codeVersionPrefix: 'outlet-' } })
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
    ['codeVersionPrefix', '', 'prefix_invalid'],
    ['codeVersionPrefix', 'ws.', 'prefix_invalid'],
    ['codeVersionPrefix', 'x'.repeat(17), 'prefix_invalid'],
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
  assert.deepEqual(checkSetting('codeVersionPrefix', '  dev_ '), { ok: true, value: 'dev_' })
  assert.deepEqual(checkSetting('errorsFilter', ['custom-', 'error', 'custom-']), { ok: true, value: ['error', 'custom-'] })
  assert.deepEqual(checkSetting('developmentSuffix', ''), { ok: true, value: '' }, 'an empty suffix turns the environment off, as before')
  for (const minutes of ERRORS_INTERVALS) assert.deepEqual(checkSetting('errorsInterval', minutes), { ok: true, value: minutes })
  for (const file of LOG_FILES) assert.ok(checkSetting('errorsFilter', [file]).ok, file)
  // What a stored value cannot be is read as the default.
  assert.deepEqual(coerceValues({ codeVersionPrefix: 'a b', errorsInterval: 7, metadataRef: 3, readMetadataRef: false }), { ...coerceValues(null), readMetadataRef: false })
  assert.deepEqual(PROJECT_SETTING_KEYS.slice().sort(), Object.keys(DEFAULT_SETTINGS).filter((key) => key !== 'b2cPath').sort())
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
  const listed: Record<string, { project: string | null; path: string; local: boolean }> = {
    shop: { project: 'p-shop', path: 'C:\\work\\shop', local: true },
    folder: { project: null, path: 'C:\\Work\\Loose\\', local: true },
    bare: { project: null, path: 'C:\\work\\bare', local: true },
    remote: { project: null, path: '/srv/shop', local: false }
  }
  let active: string | null = 'shop'
  const scope = createSettingsScope({
    active: async () => (active ? { id: active, path: listed[active].path, local: listed[active].local } : null),
    projectOf: async (id) => listed[id].project,
    configFolder: async (root) => (root.includes('Loose') ? root : null),
    platform: 'win32'
  })
  assert.equal(await scope(), 'project:p-shop')
  active = 'folder'
  assert.equal(await scope(), 'folder:c:/work/loose', 'the folder, compared as the sandbox choice compares it')
  assert.equal(folderScope('/home/me/Loose/', 'linux'), 'folder:/home/me/Loose')
  active = 'bare'
  assert.equal(await scope(), null, 'no project and no dw.json: nowhere')
  active = 'remote'
  assert.equal(await scope(), null, 'a remote folder is never read')
  active = null
  assert.equal(await scope(), null)

  // Nowhere: the defaults are read and a project's value cannot be set; the b2c path still can.
  const { settings } = over({}, null)
  assert.deepEqual(await settings.read(), { ...DEFAULT_SETTINGS })
  await assert.rejects(settings.set('codeVersionPrefix', 'dev_'), (error: unknown) => (error as { code?: string }).code === 'settings_no_project')
  await settings.set('b2cPath', 'b2c-next')
  assert.equal(await settings.b2cPath(), 'b2c-next')
  assert.equal((await settings.state()).scope, null)
})

test('a scope that cannot be read is none, never a throw', async () => {
  const scope = createSettingsScope({
    active: async () => {
      throw new Error('host down')
    },
    projectOf: async () => null,
    configFolder: async () => null,
    platform: 'linux'
  })
  assert.equal(await scope(), null)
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
