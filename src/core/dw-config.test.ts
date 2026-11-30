// The mapping of dw.json to b2c's variables and to the state of each role, on invented files in
// temporary folders.
import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasConfigFile, hasCredentials, loadConfig, locateConfig, mainCheckoutOf, mapRole, sandboxName } from './dw-config'
import { assertNoSecrets, INVENTED_CONFIGS, INVENTED_DW, INVENTED_DW_WITH_CONFIGS, makeWorkspace } from './test-support'

const SUFFIXES = { development: '-dev', staging: '-stg', production: '-prd' }

test('maps the plain keys to the sandbox', () => {
  assert.deepEqual(mapRole(INVENTED_DW, 'sandbox', SUFFIXES), {
    state: 'ready',
    vars: {
      SFCC_SERVER: INVENTED_DW.hostname,
      SFCC_USERNAME: INVENTED_DW.username,
      SFCC_PASSWORD: INVENTED_DW.password,
      SFCC_CLIENT_ID: INVENTED_DW['client-id'],
      SFCC_CLIENT_SECRET: INVENTED_DW['client-secret'],
      SFCC_SHORTCODE: INVENTED_DW['short-code'],
      SFCC_TENANT_ID: INVENTED_DW['tenant-id']
    }
  })
})

test('maps the suffixed keys to their role, with no fallback to the plain ones', () => {
  // Development has no username, password, short code or tenant: they stay absent.
  assert.deepEqual(mapRole(INVENTED_DW, 'development', SUFFIXES), {
    state: 'ready',
    vars: {
      SFCC_SERVER: INVENTED_DW['hostname-dev'],
      SFCC_CLIENT_ID: INVENTED_DW['client-id-dev'],
      SFCC_CLIENT_SECRET: INVENTED_DW['client-secret-dev']
    }
  })
  // Staging's empty secret is absent, never the sandbox's: a host with no usable credentials.
  assert.deepEqual(mapRole(INVENTED_DW, 'staging', SUFFIXES), {
    state: 'incomplete',
    reason: 'credentials_missing',
    vars: { SFCC_SERVER: INVENTED_DW['hostname-stg'], SFCC_CLIENT_ID: INVENTED_DW['client-id-stg'] }
  })
})

test('a role is absent unless its hostname key exists and is not empty', () => {
  // Production has a client id and secret but no hostname-prd: absent, its values still known.
  assert.deepEqual(mapRole(INVENTED_DW, 'production', SUFFIXES), {
    state: 'absent',
    vars: { SFCC_CLIENT_ID: INVENTED_DW['client-id-prd'], SFCC_CLIENT_SECRET: INVENTED_DW['client-secret-prd'] }
  })
  assert.equal(mapRole({ ...INVENTED_DW, 'hostname-prd': '' }, 'production', SUFFIXES).state, 'absent')
  assert.equal(mapRole({ ...INVENTED_DW, 'hostname-prd': '   ' }, 'production', SUFFIXES).state, 'absent')
  assert.equal(mapRole({ ...INVENTED_DW, hostname: '' }, 'sandbox', SUFFIXES).state, 'absent')
  assert.equal(mapRole({ ...INVENTED_DW, 'hostname-prd': 'production-01.example.com' }, 'production', SUFFIXES).state, 'ready')
  assert.deepEqual(mapRole({ hostname: 42 }, 'sandbox', SUFFIXES), { state: 'absent', vars: {} }, 'only strings count')
  assert.deepEqual(mapRole(null, 'sandbox', SUFFIXES), { state: 'absent', vars: {} })
  assert.deepEqual(mapRole(['hostname'], 'sandbox', SUFFIXES), { state: 'absent', vars: {} })
})

test('a role with a host is ready only with credentials one of its sign-in methods can use', () => {
  const host = { hostname: 'sandbox-03.example.com', 'hostname-dev': 'dev-03.example.com' }
  const state = (dw: Record<string, string>, role: 'sandbox' | 'development') => {
    const { state: answer, reason } = mapRole({ ...host, ...dw }, role, SUFFIXES)
    return reason ? `${answer}: ${reason}` : answer
  }
  assert.equal(state({}, 'sandbox'), 'incomplete: credentials_missing')
  assert.equal(state({ 'client-id': 'id' }, 'sandbox'), 'incomplete: credentials_missing')
  assert.equal(state({ 'client-secret': 'secret' }, 'sandbox'), 'incomplete: credentials_missing')
  assert.equal(state({ username: 'user', password: '' }, 'sandbox'), 'incomplete: credentials_missing')
  assert.equal(state({ 'client-id': 'id', 'client-secret': 'secret' }, 'sandbox'), 'ready')
  // A user and password sign in on the sandbox only.
  assert.equal(state({ username: 'user', password: 'pass' }, 'sandbox'), 'ready')
  assert.equal(state({ 'username-dev': 'user', 'password-dev': 'pass' }, 'development'), 'incomplete: credentials_missing')
  assert.equal(state({ 'client-id-dev': 'id', 'client-secret-dev': 'secret' }, 'development'), 'ready')
  assert.ok(hasCredentials('sandbox', { SFCC_USERNAME: 'u', SFCC_PASSWORD: 'p' }))
  assert.ok(!hasCredentials('production', { SFCC_USERNAME: 'u', SFCC_PASSWORD: 'p' }))
})

test('a value with a control character makes its role unusable, whichever key holds it', () => {
  for (const key of ['hostname', 'username', 'password', 'client-id', 'client-secret', 'short-code', 'tenant-id']) {
    for (const bad of ['a\u0000b', 'a\nb', 'a\tb', 'a\u001fb', 'a\u007fb']) {
      const role = mapRole({ ...INVENTED_DW, [key]: bad }, 'sandbox', SUFFIXES)
      assert.equal(role.state, 'incomplete', `${key} ${JSON.stringify(bad)}`)
      assert.equal(role.reason, 'value_invalid', `${key} ${JSON.stringify(bad)}`)
    }
  }
  // Another role's keys do not matter.
  assert.equal(mapRole({ ...INVENTED_DW, 'client-secret-dev': 'a\u0000b' }, 'sandbox', SUFFIXES).state, 'ready')
})

test('follows the suffixes set in Settings, and refuses an empty or shared one', () => {
  const dw = { 'hostname.dev': 'dev-03.example.com', 'client-id.dev': 'id', 'client-secret.dev': 'secret', hostname: 'sbx.example.com' }
  assert.deepEqual(mapRole(dw, 'development', { ...SUFFIXES, development: '.dev' }), {
    state: 'ready',
    vars: { SFCC_SERVER: 'dev-03.example.com', SFCC_CLIENT_ID: 'id', SFCC_CLIENT_SECRET: 'secret' }
  })
  assert.deepEqual(mapRole(dw, 'development', { ...SUFFIXES, development: '' }), { state: 'absent', vars: {} })
  assert.deepEqual(mapRole(INVENTED_DW, 'development', { ...SUFFIXES, staging: '-dev' }), { state: 'absent', vars: {} })
})

test('reads dw.json at the workspace root, a configured file, or none', async () => {
  const root = makeWorkspace()
  try {
    const options = { root, configFile: '', suffixes: SUFFIXES }
    const loaded = await loadConfig(options)
    assert.equal(loaded.state, 'ok')
    assert.equal(loaded.roles.development.vars.SFCC_SERVER, INVENTED_DW['hostname-dev'])
    assert.deepEqual(
      Object.fromEntries(Object.entries(loaded.roles).map(([role, config]) => [role, config.state])),
      { sandbox: 'ready', development: 'ready', staging: 'incomplete', production: 'absent' }
    )
    assert.equal((await loadConfig({ ...options, root: null })).state, 'missing')

    mkdirSync(join(root, 'config'))
    writeFileSync(join(root, 'config', 'other.json'), JSON.stringify({ hostname: 'other-01.example.com' }))
    assert.equal((await loadConfig({ ...options, configFile: 'config/other.json' })).roles.sandbox.vars.SFCC_SERVER, 'other-01.example.com')
    assert.equal((await loadConfig({ ...options, configFile: join(root, 'config', 'other.json') })).roles.sandbox.vars.SFCC_SERVER, 'other-01.example.com')
    const missing = await loadConfig({ ...options, configFile: 'missing.json' })
    assert.equal(missing.state, 'missing')
    assert.deepEqual(missing.roles.sandbox, { state: 'absent', vars: {} })

    // A byte order mark is accepted.
    writeFileSync(join(root, 'dw.json'), `﻿${JSON.stringify({ hostname: 'bom-01.example.com' })}`)
    assert.equal((await loadConfig(options)).roles.sandbox.vars.SFCC_SERVER, 'bom-01.example.com')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a worktree with no dw.json reads the one of the main checkout', async () => {
  const base = mkdtempSync(join(tmpdir(), 'sfcc-tools-git-'))
  try {
    const main = join(base, 'main')
    const worktree = join(base, 'worktrees', 'feature')
    mkdirSync(join(main, '.git', 'worktrees', 'feature'), { recursive: true })
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(main, '.git', 'worktrees', 'feature', 'commondir'), '../..\n')
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'feature')}\n`)
    writeFileSync(join(main, 'dw.json'), JSON.stringify(INVENTED_DW))

    assert.equal(await mainCheckoutOf(worktree), main)
    assert.equal(await mainCheckoutOf(main), null, 'a main checkout has a .git folder, not a file')
    assert.equal((await locateConfig(worktree, ''))?.path, join(main, 'dw.json'))
    assert.equal((await loadConfig({ root: worktree, configFile: '', suffixes: SUFFIXES })).roles.sandbox.vars.SFCC_SERVER, INVENTED_DW.hostname)

    // The worktree's own file wins.
    writeFileSync(join(worktree, 'dw.json'), JSON.stringify({ hostname: 'worktree-01.example.com' }))
    assert.equal((await loadConfig({ root: worktree, configFile: '', suffixes: SUFFIXES })).roles.sandbox.vars.SFCC_SERVER, 'worktree-01.example.com')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a file that is not a JSON object is invalid, with every role absent and nothing of it quoted', async () => {
  for (const text of [`{"hostname": "${INVENTED_DW.hostname}", "password": "${INVENTED_DW.password}" oops`, `["${INVENTED_DW.hostname}"]`, `"${INVENTED_DW.password}"`, '']) {
    const root = makeWorkspace(text)
    try {
      const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES })
      assert.equal(loaded.state, 'invalid', text)
      for (const role of Object.values(loaded.roles)) assert.deepEqual(role, { state: 'absent', vars: {} })
      assertNoSecrets(JSON.stringify(loaded), 'the answer')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('whether a workspace has a file is told without reading it: its own, its main checkout’s, or the setting’s', async () => {
  const base = mkdtempSync(join(tmpdir(), 'sfcc-tools-has-'))
  try {
    const main = join(base, 'main')
    const worktree = join(base, 'worktrees', 'feature')
    const other = join(base, 'other')
    mkdirSync(join(main, '.git', 'worktrees', 'feature'), { recursive: true })
    mkdirSync(worktree, { recursive: true })
    mkdirSync(other, { recursive: true })
    writeFileSync(join(main, '.git', 'worktrees', 'feature', 'commondir'), '../..\n')
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'feature')}\n`)
    writeFileSync(join(main, 'dw.json'), JSON.stringify(INVENTED_DW))
    // Only whether each place holds a file is asked; dw.json itself is never read.
    const asked: string[] = []
    const isFile = async (path: string) => {
      asked.push(path)
      return path === join(main, 'dw.json') || path === join(other, 'config', 'other.json')
    }
    const read: string[] = []
    const fs = { readText: async (path: string) => (read.push(path), path.endsWith('dw.json') ? 'never' : (await locateGit(path))) }
    async function locateGit(path: string): Promise<string | null> {
      const { readFile } = await import('node:fs/promises')
      return readFile(path, 'utf8').catch(() => null)
    }
    assert.equal(await hasConfigFile(main, '', isFile, fs), true)
    assert.equal(await hasConfigFile(worktree, '', isFile, fs), true, 'a worktree uses its main checkout’s')
    assert.equal(await hasConfigFile(other, '', isFile, fs), false)
    assert.equal(await hasConfigFile(other, 'config/other.json', isFile, fs), true, 'the setting, relative to the workspace')
    assert.ok(asked.length > 0)
    assert.ok(!read.some((path) => path.endsWith('dw.json') || path.endsWith('other.json')), 'no configuration file was read')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// Other sandboxes under `configs`

async function withConfigs(check: (root: string) => Promise<void>, dw: unknown = INVENTED_DW_WITH_CONFIGS): Promise<void> {
  const root = makeWorkspace(JSON.stringify(dw))
  try {
    await check(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const chose = (name: string | null) => async () => name

test('the sandbox is the plain keys by default, and the file lists the names of its configs', () =>
  withConfigs(async (root) => {
    const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES })
    assert.deepEqual(loaded.sandboxes, ['alpha', 'beta'])
    assert.equal(loaded.chosen, null)
    assert.equal(loaded.folder, root)
    assert.deepEqual(loaded.roles.sandbox, mapRole(INVENTED_DW, 'sandbox', SUFFIXES))
    // Chosen as null or empty: the plain keys too.
    for (const none of [null, '']) assert.deepEqual((await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose(none) })).roles.sandbox, loaded.roles.sandbox)
    // The other roles never read an entry.
    assert.deepEqual(loaded.roles.development, mapRole(INVENTED_DW, 'development', SUFFIXES))
  }))

test('the sandbox is the entry chosen, read from its own keys with no fallback to the plain ones', () =>
  withConfigs(async (root) => {
    let asked: string | null = null
    const loaded = await loadConfig({
      root,
      configFile: '',
      suffixes: SUFFIXES,
      sandbox: async (folder) => {
        asked = folder
        return 'beta'
      }
    })
    assert.equal(asked, root, 'asked for the folder the file was read in')
    assert.equal(loaded.chosen, 'beta')
    // beta has no user, password, short code or tenant: they stay absent, never the plain keys'.
    assert.deepEqual(loaded.roles.sandbox, {
      state: 'ready',
      vars: { SFCC_SERVER: 'beta-03.example.com', SFCC_CLIENT_ID: 'invented-beta-client-id', SFCC_CLIENT_SECRET: 'invented-beta-client-secret' }
    })
    assert.deepEqual(loaded.roles.staging, mapRole(INVENTED_DW, 'staging', SUFFIXES))
    // The plain keys and every entry are handed back to be masked, the chosen one included.
    const others = JSON.stringify(loaded.others)
    for (const value of [INVENTED_DW.password, INVENTED_DW.hostname, 'Invented-Alpha-Password-2', 'beta-03.example.com']) assert.ok(others.includes(value), value)
  }))

test('a name chosen that the file no longer lists leaves the sandbox incomplete, never the plain keys', () =>
  withConfigs(async (root) => {
    const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('gamma') })
    assert.deepEqual(loaded.roles.sandbox, { state: 'incomplete', reason: 'sandbox_not_found', vars: {} })
    assert.equal(loaded.chosen, 'gamma')
    assert.deepEqual(loaded.sandboxes, ['alpha', 'beta'])
    // Still masked: the plain keys too, since they are not the sandbox now.
    assert.ok(JSON.stringify(loaded.others).includes(INVENTED_DW['client-secret']))
  }))

test('only an object with a usable name is listed; every entry is masked whatever its name', () =>
  withConfigs(
    async (root) => {
      const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES })
      assert.deepEqual(loaded.sandboxes, ['alpha', 'with spaces'])
      const others = JSON.stringify(loaded.others)
      for (const value of ['dup-04.example.com', 'blank-05.example.com', 'ctl-06.example.com', 'long-07.example.com', 'nameless-08.example.com']) assert.ok(others.includes(value), value)
      // The first entry of a name is the one read.
      const alpha = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('alpha') })
      assert.equal(alpha.roles.sandbox.vars.SFCC_SERVER, 'alpha-02.example.com')
    },
    {
      hostname: 'sandbox-01.example.com',
      configs: [
        INVENTED_CONFIGS[0],
        { ...INVENTED_CONFIGS[1], name: 'alpha', hostname: 'dup-04.example.com' },
        { name: '  ', hostname: 'blank-05.example.com' },
        { name: 'tab\there', hostname: 'ctl-06.example.com' },
        { name: 'x'.repeat(65), hostname: 'long-07.example.com' },
        { hostname: 'nameless-08.example.com' },
        { name: 'with spaces', hostname: 'spaces-09.example.com' },
        'not an object',
        null
      ]
    }
  ))

test('a file whose configs is not a list lists none; a worktree reads its main checkout’s and names that folder', async () => {
  await withConfigs(
    async (root) => {
      const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('alpha') })
      assert.deepEqual(loaded.sandboxes, [])
      assert.deepEqual(loaded.roles.sandbox, { state: 'incomplete', reason: 'sandbox_not_found', vars: {} })
    },
    { ...INVENTED_DW, configs: { alpha: INVENTED_CONFIGS[0] } }
  )
  const base = mkdtempSync(join(tmpdir(), 'sfcc-tools-git-'))
  try {
    const main = join(base, 'main')
    const worktree = join(base, 'worktrees', 'feature')
    mkdirSync(join(main, '.git', 'worktrees', 'feature'), { recursive: true })
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(main, '.git', 'worktrees', 'feature', 'commondir'), '../..\n')
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'feature')}\n`)
    writeFileSync(join(main, 'dw.json'), JSON.stringify(INVENTED_DW_WITH_CONFIGS))
    const asked: string[] = []
    const loaded = await loadConfig({
      root: worktree,
      configFile: '',
      suffixes: SUFFIXES,
      sandbox: async (folder) => {
        asked.push(folder)
        return 'alpha'
      }
    })
    assert.deepEqual(asked, [main], 'the choice of the file the worktrees share')
    assert.equal(loaded.folder, main)
    assert.equal(loaded.roles.sandbox.vars.SFCC_SERVER, 'alpha-02.example.com')
    // With the setting naming a file, the choice is kept for the workspace itself.
    assert.equal((await loadConfig({ root: worktree, configFile: join(main, 'dw.json'), suffixes: SUFFIXES })).folder, worktree)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a name is listed only when it can be shown and chosen', () => {
  assert.equal(sandboxName('alpha'), 'alpha')
  assert.equal(sandboxName('x'.repeat(64)), 'x'.repeat(64))
  for (const bad of ['', '   ', 'x'.repeat(65), 'a\nb', 'a\u0000', 42, null, undefined, {}]) assert.equal(sandboxName(bad), null, JSON.stringify(bad))
})

test('a top-level name names the plain keys’ sandbox, for display only, by the rules of a name of configs', () =>
  withConfigs(async (root) => {
    const loaded = await loadConfig({ root, configFile: '', suffixes: SUFFIXES })
    assert.equal(loaded.plainName, 'garden')
    // Nothing else changes with it: the plain keys are still the sandbox, chosen as null.
    assert.equal(loaded.chosen, null)
    assert.deepEqual(loaded.roles.sandbox, mapRole(INVENTED_DW, 'sandbox', SUFFIXES))
    assert.deepEqual(loaded.sandboxes, ['alpha', 'beta'])
    // Not a value to mask: it is no credential and no host.
    assert.ok(!JSON.stringify(loaded.others).includes('garden'))
    for (const bad of ['', '   ', 'x'.repeat(65), 'tab\there', 42, null, { name: 'garden' }]) {
      const file = { ...INVENTED_DW_WITH_CONFIGS, name: bad }
      await withConfigs(async (other) => assert.equal((await loadConfig({ root: other, configFile: '', suffixes: SUFFIXES })).plainName, null, JSON.stringify(bad)), file)
    }
  }, { ...INVENTED_DW_WITH_CONFIGS, name: 'garden' }))

// ---------------------------------------------------------------------------------------------
// How the client's secret is sent (`client-auth-method`)

test('client-auth-method: each of b2c’s values is read for the plain keys, a suffixed role and an entry of configs', async () => {
  {
    // b2c's own values, as its dw.json schema and its --client-auth-method help list them.
    for (const method of ['basic', 'basic-unencoded', 'body']) {
      // The plain keys: the sandbox.
      const plain = mapRole({ ...INVENTED_DW, 'client-auth-method': method }, 'sandbox', SUFFIXES)
      assert.equal(plain.state, 'ready', method)
      assert.equal(plain.clientAuthMethod, method)
      assert.deepEqual(plain.vars, mapRole(INVENTED_DW, 'sandbox', SUFFIXES).vars, 'never among the values masked')
      // A suffixed role, under its own suffix only: the plain key is no fallback, nor the other way.
      const development = mapRole({ ...INVENTED_DW, 'client-auth-method-dev': method }, 'development', SUFFIXES)
      assert.equal(development.clientAuthMethod, method)
      assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method': method }, 'development', SUFFIXES).clientAuthMethod, undefined)
      assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method-dev': method }, 'sandbox', SUFFIXES).clientAuthMethod, undefined)
      // An entry of configs, chosen: its own key, never the plain keys'.
      const dw = { ...INVENTED_DW, 'client-auth-method': 'basic', configs: [INVENTED_CONFIGS[0], { ...INVENTED_CONFIGS[1], 'client-auth-method': method }] }
      await withConfigs(async (root) => {
        const beta = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('beta') })
        assert.equal(beta.roles.sandbox.state, 'ready')
        assert.equal(beta.roles.sandbox.clientAuthMethod, method)
        const alpha = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('alpha') })
        assert.equal(alpha.roles.sandbox.clientAuthMethod, undefined, 'alpha names none: b2c’s default, not the plain keys’')
        assert.ok(!JSON.stringify(beta.others).includes(`"${method}"`), 'not among the values masked')
      }, dw)
    }
    // Left out, null or blank: none, as for every key.
    for (const none of [undefined, null, '', '  ']) assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method': none }, 'sandbox', SUFFIXES).clientAuthMethod, undefined)
  }
})

test('client-auth-method: any value b2c does not know leaves the role incomplete with a reason of its own, never the default', () => {
  for (const bad of ['Body', 'BASIC', 'post', 'basic ', 'client_secret_post', 'body\n', 1, true, ['body'], { method: 'body' }]) {
    const role = mapRole({ ...INVENTED_DW, 'client-auth-method': bad }, 'sandbox', SUFFIXES)
    assert.deepEqual([role.state, role.reason, role.clientAuthMethod], ['incomplete', 'auth_method_invalid', undefined], JSON.stringify(bad))
    const staging = mapRole({ ...INVENTED_DW, 'client-secret-stg': 'secret', 'client-auth-method-stg': bad }, 'staging', SUFFIXES)
    assert.equal(staging.reason, 'auth_method_invalid', JSON.stringify(bad))
  }
  // A role with no host stays absent whatever the key holds.
  assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method-prd': 'post' }, 'production', SUFFIXES).state, 'absent')
})

test('client-auth-method: b2c’s other spelling clientAuthMethod is read too, by the same rule, and two spellings that differ are refused', async () => {
  for (const method of ['basic', 'basic-unencoded', 'body']) {
    // The other spelling alone: the plain keys, a suffixed role, an entry of configs.
    assert.equal(mapRole({ ...INVENTED_DW, clientAuthMethod: method }, 'sandbox', SUFFIXES).clientAuthMethod, method)
    assert.equal(mapRole({ ...INVENTED_DW, 'clientAuthMethod-dev': method }, 'development', SUFFIXES).clientAuthMethod, method)
    assert.equal(mapRole({ ...INVENTED_DW, clientAuthMethod: method }, 'development', SUFFIXES).clientAuthMethod, undefined, 'no fallback')
    const dw = { ...INVENTED_DW, configs: [INVENTED_CONFIGS[0], { ...INVENTED_CONFIGS[1], clientAuthMethod: method }] }
    await withConfigs(async (root) => {
      const beta = await loadConfig({ root, configFile: '', suffixes: SUFFIXES, sandbox: chose('beta') })
      assert.equal(beta.roles.sandbox.clientAuthMethod, method)
    }, dw)
    // Both spellings, alike: that method.
    assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method': method, clientAuthMethod: method }, 'sandbox', SUFFIXES).clientAuthMethod, method)
  }
  // Both spellings that differ: refused, whichever b2c would keep (the first in the file).
  for (const [kebab, camel] of [['body', 'basic'], ['basic', 'body'], ['basic-unencoded', 'basic']]) {
    for (const dw of [{ ...INVENTED_DW, 'client-auth-method': kebab, clientAuthMethod: camel }, { ...INVENTED_DW, clientAuthMethod: camel, 'client-auth-method': kebab }]) {
      const role = mapRole(dw, 'sandbox', SUFFIXES)
      assert.deepEqual([role.state, role.reason, role.clientAuthMethod], ['incomplete', 'auth_method_invalid', undefined], JSON.stringify([kebab, camel]))
    }
  }
  // The other spelling with a value b2c does not know: refused as for the first.
  assert.equal(mapRole({ ...INVENTED_DW, clientAuthMethod: 'Body' }, 'sandbox', SUFFIXES).reason, 'auth_method_invalid')
  assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method': 'body', clientAuthMethod: 'post' }, 'sandbox', SUFFIXES).reason, 'auth_method_invalid')
  // A blank other spelling is none, as for every key.
  assert.equal(mapRole({ ...INVENTED_DW, 'client-auth-method': 'body', clientAuthMethod: '' }, 'sandbox', SUFFIXES).clientAuthMethod, 'body')
})
