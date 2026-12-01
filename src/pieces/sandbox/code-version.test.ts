// Code version names: how they are derived from a workspace's branch or name, with no setting,
// and kept per workspace id; and that a ticket name passes everywhere a name goes.
import { assert, test } from 'orca/testing'
import { argumentWithValue, commandFor, escapeShimArgument, unsafeShimArgument } from '../../core/b2c'
import { guard, refusedFlag } from '../../core/instances'
import { baseNameOf, DEFAULT_PREFIX, deriveName, MAX_SLUG, MAX_TICKET_DIGITS, MAX_TICKET_KEY, slugOf, ticketOf, versionFor } from './code-version'

test('a slug is lower case letters, digits and single hyphens, bounded in length', () => {
  assert.equal(slugOf('Checkout Fix'), 'checkout-fix')
  assert.equal(slugOf('feature/PLP_filters'), 'feature-plp-filters')
  assert.equal(slugOf('Tienda Señor_2'), 'tienda-senor-2')
  assert.equal(slugOf('--Shop--'), 'shop')
  assert.equal(slugOf('a % & ^ | < > ! " b'), 'a-b', 'nothing cmd.exe reads survives')
  assert.equal(slugOf('***'), 'workspace')
  assert.equal(slugOf(''), 'workspace')
  const long = slugOf('x'.repeat(39) + ' tail of a very long workspace name')
  assert.ok(long.length <= MAX_SLUG)
  assert.ok(!long.endsWith('-'), 'a cut never leaves a trailing hyphen')
  assert.match(slugOf('Ünïcödé Wörkspace'), /^[a-z0-9-]+$/)
})

test('a ticket is an upper-case key, a hyphen and digits, as it stands, never part of a longer run of letters or digits', () => {
  const found: [string, string][] = [
    ['ABC-1234', 'ABC-1234'],
    ['feature/ABC-1234-fix-cart', 'ABC-1234'],
    ['refs/heads/bugfix/SHOP-77', 'SHOP-77'],
    ['ABC-1234 checkout fix', 'ABC-1234'],
    ['fix (ABC-1234)', 'ABC-1234'],
    ['fix_ABC-1234_cart', 'ABC-1234'],
    ['xyz-ABC-12', 'ABC-12'],
    ['ABC-12-34', 'ABC-12'],
    ['ABC-007', 'ABC-007'],
    ['AB-1', 'AB-1'],
    ['A1-5', 'A1-5'],
    ['SHOP2-9', 'SHOP2-9'],
    ['XABC-12', 'XABC-12'],
    ['Cart ABC-x then SHOP-9', 'SHOP-9'],
    ['shop-9 then ABC-1', 'ABC-1'],
    [`${'K'.repeat(MAX_TICKET_KEY)}-${'9'.repeat(MAX_TICKET_DIGITS)}`, `${'K'.repeat(MAX_TICKET_KEY)}-${'9'.repeat(MAX_TICKET_DIGITS)}`]
  ]
  for (const [text, ticket] of found) assert.equal(ticketOf(text), ticket, text)
  const none = [
    // Lower case, or mixed, never counts.
    'feature/abc-1234-fix',
    'abc-1234',
    'Abc-12',
    'aBC-12',
    // The key: two characters at least, a capital first.
    'A-1',
    '1ABC-12',
    // Part of a longer run of letters or digits on either side.
    'xABC-12',
    'ABC-12x',
    'ÑABC-12',
    'ABCÉ-12',
    'ABC-12ñ',
    'ABC-١٢',
    // One hyphen, then digits.
    'ABC--12',
    'ABC 12',
    'ABC_12',
    'ABC12',
    'ABC-',
    '-12',
    // Past the bounds.
    `${'K'.repeat(MAX_TICKET_KEY + 1)}-1`,
    `ABC-${'9'.repeat(MAX_TICKET_DIGITS + 1)}`,
    'checkout fix',
    ''
  ]
  for (const text of none) assert.equal(ticketOf(text), null, text)
})

test('the branch is looked at first, then the name; with neither, the name is ws- and the slug', () => {
  const cases: [{ name: string; branch: string | null }, string][] = [
    [{ name: 'Checkout fix', branch: 'feature/ABC-1234-fix-cart' }, 'ABC-1234'],
    [{ name: 'SHOP-77 checkout', branch: 'main' }, 'SHOP-77'],
    [{ name: 'SHOP-77 checkout', branch: null }, 'SHOP-77'],
    [{ name: 'SHOP-77 checkout', branch: 'feature/ABC-1234' }, 'ABC-1234'],
    [{ name: 'Cart', branch: 'feature/abc-1234-fix' }, 'ws-cart'],
    [{ name: 'feature/abc-1234-fix', branch: 'feature/abc-1234-fix' }, 'ws-feature-abc-1234-fix'],
    [{ name: 'Checkout', branch: null }, 'ws-checkout'],
    [{ name: 'Tienda Señor', branch: 'main' }, 'ws-tienda-senor']
  ]
  for (const [workspace, name] of cases) assert.equal(baseNameOf(workspace), name, JSON.stringify(workspace))
  assert.equal(DEFAULT_PREFIX, 'ws-')
})

test('a name another workspace holds gets a number, in any letter case', () => {
  assert.equal(deriveName({ name: 'Shop' }, []), 'ws-shop')
  assert.equal(deriveName({ name: 'Shop' }, ['ws-shop']), 'ws-shop-2')
  assert.equal(deriveName({ name: 'shop' }, ['WS-SHOP', 'ws-shop-2']), 'ws-shop-3')
  assert.equal(deriveName({ name: 'ABC-1234' }, []), 'ABC-1234')
  assert.equal(deriveName({ name: 'ABC-1234' }, ['ABC-1234']), 'ABC-1234-2')
  assert.equal(deriveName({ name: 'ABC-1234' }, ['abc-1234']), 'ABC-1234-2', 'a listed abc-1234 is the same version')
  assert.equal(deriveName({ name: 'ABC-1234' }, ['abc-1234', 'Abc-1234-2']), 'ABC-1234-3')
})

test('the name is stored per workspace id, so a rename or a new branch keeps the version', () => {
  const first = versionFor({}, { id: 'w1', name: 'Checkout' })
  assert.equal(first.name, 'ws-checkout')
  assert.deepEqual(first.names, { w1: 'ws-checkout' })

  const renamed = versionFor(first.names, { id: 'w1', name: 'Checkout, renamed' })
  assert.equal(renamed.name, 'ws-checkout', 'the stored name wins over the new one')
  assert.equal(renamed.names, first.names, 'nothing new to store')

  const branched = versionFor(first.names, { id: 'w1', name: 'Checkout', branch: 'feature/ABC-1234' })
  assert.equal(branched.name, 'ws-checkout', 'a ticket in a branch taken later never renames a workspace that has a version')

  const twin = versionFor(first.names, { id: 'w2', name: 'Checkout' })
  assert.equal(twin.name, 'ws-checkout-2', 'two workspaces with one name never share a version')

  const afterPending = versionFor({}, { id: 'w3', name: 'Checkout' }, ['ws-checkout'])
  assert.equal(afterPending.name, 'ws-checkout-2', 'a version waiting to be deleted is not reused')
})

test('two workspaces of one ticket get ABC-1234 and ABC-1234-2; a pending one is never reused', () => {
  const one = versionFor({}, { id: 'w1', name: 'ABC-1234 cart' })
  const two = versionFor(one.names, { id: 'w2', name: 'cart again', branch: 'bugfix/ABC-1234' })
  assert.deepEqual(two.names, { w1: 'ABC-1234', w2: 'ABC-1234-2' })
  const pending = versionFor({}, { id: 'w3', name: 'ABC-1234' }, ['abc-1234'])
  assert.equal(pending.name, 'ABC-1234-2')
})

test('a ticket name is a valid code version wherever a name goes', () => {
  const values = ['sandbox-01.example.com', 'client-id-example', 'client-secret-example', 'user@example.com', 'p4ssw0rd-example']
  for (const name of ['ABC-1234', 'ABC-1234-2', `${'K'.repeat(MAX_TICKET_KEY)}-${'9'.repeat(MAX_TICKET_DIGITS)}-10`]) {
    // WebDAV and the views: a folder name of letters, digits and hyphens, nothing a URL escapes.
    assert.match(name, /^[A-Za-z0-9-]+$/)
    assert.equal(encodeURIComponent(name), name)
    assert.ok(name.length <= 24, name)
    for (const args of [
      ['code', 'deploy', '--code-version', name, '--activate'],
      ['code', 'watch', '--code-version', name],
      ['code', 'activate', name, '--reload'],
      ['code', 'delete', name, '--force'],
      ['code', 'deploy', '--code-version', name]
    ]) {
      // The role guard and the flag allow list.
      assert.deepEqual(guard(args, 'sandbox'), { ok: true, needsRole: true }, args.join(' '))
      assert.equal(refusedFlag(args), -1, args.join(' '))
      // No value of dw.json (invented ones here) is found in it.
      assert.equal(argumentWithValue(args, values), -1, args.join(' '))
      // A `.cmd` shim takes it: none of cmd.exe's characters, and its escaping leaves it whole.
      assert.equal(unsafeShimArgument(args), -1, args.join(' '))
      assert.ok(escapeShimArgument(name).includes(name), 'nothing of the name itself is escaped')
      assert.equal(commandFor('C:\\tools\\b2c.cmd', args, { platform: 'win32', env: {} }).verbatim, true, 'started through the shim, not refused')
      assert.deepEqual(commandFor('/usr/local/bin/b2c', args, { platform: 'linux', env: {} }).args, args)
    }
  }
})
