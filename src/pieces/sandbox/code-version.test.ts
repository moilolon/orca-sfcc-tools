// Code version names: how they are derived from a workspace's name, its ticket or its branch, and
// kept per workspace id; and that a ticket name passes everywhere a name goes.
import { assert, test } from 'orca/testing'
import { argumentWithValue, commandFor, escapeShimArgument, unsafeShimArgument } from '../../core/b2c'
import { guard, refusedFlag } from '../../core/instances'
import { checkSetting, MAX_TICKET_KEY as SETTINGS_MAX_TICKET_KEY, MAX_TICKET_KEYS as SETTINGS_MAX_TICKET_KEYS } from '../../core/settings'
import {
  baseNameOf,
  DEFAULT_PREFIX,
  deriveName,
  MAX_SLUG,
  MAX_TICKET_DIGITS,
  MAX_TICKET_KEY,
  MAX_TICKET_KEYS,
  prefixOf,
  slugOf,
  ticketKeysOf,
  ticketOf,
  versionFor,
  type Naming
} from './code-version'

const WS: Naming = { prefix: 'ws-', ticketKeys: [] }
const TICKETS: Naming = { prefix: 'ws-', ticketKeys: ['ABC', 'SHOP'] }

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

test('the prefix keeps only safe characters, and falls back to the default when not a text', () => {
  assert.equal(prefixOf('ws-'), 'ws-')
  assert.equal(prefixOf('dev_'), 'dev_')
  assert.equal(prefixOf('a b/c%'), 'abc')
  assert.equal(prefixOf(''), DEFAULT_PREFIX, 'never empty')
  assert.equal(prefixOf('%%%'), DEFAULT_PREFIX)
  assert.equal(prefixOf(undefined), DEFAULT_PREFIX)
  assert.equal(prefixOf(7), DEFAULT_PREFIX)
  assert.equal(prefixOf('p'.repeat(40)).length, 16)
})

test('a ticket is a key in any letter case, a hyphen and digits, never part of a longer word or number', () => {
  const keys = ['ABC']
  const found: [string, string][] = [
    ['ABC-1234', 'ABC-1234'],
    ['abc-1234', 'ABC-1234'],
    ['Abc-7', 'ABC-7'],
    ['feature/abc-1234-fix-cart', 'ABC-1234'],
    ['refs/heads/feature/ABC-1234', 'ABC-1234'],
    ['ABC-1234 checkout fix', 'ABC-1234'],
    ['fix (abc-1234)', 'ABC-1234'],
    ['fix_abc-1234_cart', 'ABC-1234'],
    ['xyz-abc-12', 'ABC-12'],
    ['abc-12-34', 'ABC-12'],
    ['abc-007', 'ABC-007'],
    ['abc-x abc-12', 'ABC-12'],
    [`abc-${'9'.repeat(MAX_TICKET_DIGITS)}`, `ABC-${'9'.repeat(MAX_TICKET_DIGITS)}`]
  ]
  for (const [text, ticket] of found) assert.equal(ticketOf(text, keys), ticket, text)
  const none = [
    'xabc-12',
    'abc-12x',
    '1abc-12',
    'abc12',
    'abc 12',
    'abc--12',
    'abc_12',
    'abc-',
    '-12',
    'abcd-12',
    'ñabc-12',
    'abcé-12',
    'abc-12ñ',
    'abc-١٢',
    `abc-${'9'.repeat(MAX_TICKET_DIGITS + 1)}`,
    'checkout fix',
    ''
  ]
  for (const text of none) assert.equal(ticketOf(text, keys), null, text)
  assert.equal(ticketOf('ABC-1234', []), null, 'no keys, no ticket')
})

test('with several keys, the first ticket of any of them in the text counts', () => {
  assert.equal(ticketOf('shop-9 then abc-1', ['ABC', 'SHOP']), 'SHOP-9')
  assert.equal(ticketOf('abc-1 then shop-9', ['ABC', 'SHOP']), 'ABC-1')
  assert.equal(ticketOf('cab-5', ['AB', 'CAB']), 'CAB-5', 'a key is never matched inside a longer word')
  assert.equal(ticketOf('ab-5', ['AB', 'CAB']), 'AB-5')
  assert.equal(ticketOf('ab1-5', ['AB']), null)
  assert.equal(ticketOf('ab1-5', ['AB1']), 'AB1-5')
})

test('the name holds the ticket first, then the branch; with neither, or no keys, the name is <prefix><slug>', () => {
  const cases: [{ name: string; branch: string | null }, Naming, string][] = [
    [{ name: 'ABC-1234 checkout', branch: 'feature/shop-9' }, TICKETS, 'ABC-1234'],
    [{ name: 'Checkout', branch: 'feature/abc-1234-fix-cart' }, TICKETS, 'ABC-1234'],
    [{ name: 'Checkout', branch: 'SHOP-77' }, TICKETS, 'SHOP-77'],
    [{ name: 'Checkout', branch: null }, TICKETS, 'ws-checkout'],
    [{ name: 'Checkout', branch: 'main' }, TICKETS, 'ws-checkout'],
    [{ name: 'xabc-1234', branch: 'abc-12x' }, TICKETS, 'ws-xabc-1234'],
    [{ name: 'abc-1234', branch: 'shop-1' }, WS, 'ws-abc-1234'],
    [{ name: 'abc-1234', branch: null }, { prefix: 'dev_', ticketKeys: ['OTHER'] }, 'dev_abc-1234']
  ]
  for (const [workspace, naming, name] of cases) assert.equal(baseNameOf(workspace, naming), name, JSON.stringify(workspace))
})

test('a name another workspace holds gets a number, in any letter case', () => {
  assert.equal(deriveName({ name: 'Shop' }, WS, []), 'ws-shop')
  assert.equal(deriveName({ name: 'Shop' }, WS, ['ws-shop']), 'ws-shop-2')
  assert.equal(deriveName({ name: 'shop' }, WS, ['WS-SHOP', 'ws-shop-2']), 'ws-shop-3')
  assert.equal(deriveName({ name: 'Shop' }, { prefix: '', ticketKeys: [] }, []), 'shop')
  assert.equal(deriveName({ name: 'abc-1234' }, TICKETS, []), 'ABC-1234')
  assert.equal(deriveName({ name: 'abc-1234' }, TICKETS, ['ABC-1234']), 'ABC-1234-2')
  assert.equal(deriveName({ name: 'abc-1234' }, TICKETS, ['abc-1234']), 'ABC-1234-2', 'a listed abc-1234 is the same version')
  assert.equal(deriveName({ name: 'abc-1234' }, TICKETS, ['abc-1234', 'Abc-1234-2']), 'ABC-1234-3')
})

test('the name is stored per workspace id, so a rename, a new prefix or new ticket keys keep the version', () => {
  const first = versionFor({}, { id: 'w1', name: 'Checkout' }, WS)
  assert.equal(first.name, 'ws-checkout')
  assert.deepEqual(first.names, { w1: 'ws-checkout' })

  const renamed = versionFor(first.names, { id: 'w1', name: 'Checkout, renamed' }, WS)
  assert.equal(renamed.name, 'ws-checkout', 'the stored name wins over the new one')
  assert.equal(renamed.names, first.names, 'nothing new to store')

  const prefixChanged = versionFor(first.names, { id: 'w1', name: 'Checkout' }, { prefix: 'other-', ticketKeys: [] })
  assert.equal(prefixChanged.name, 'ws-checkout', 'a new prefix applies to new workspaces only')

  const keysSet = versionFor(first.names, { id: 'w1', name: 'Checkout', branch: 'feature/abc-1234' }, TICKETS)
  assert.equal(keysSet.name, 'ws-checkout', 'ticket keys set later never rename a workspace that has a version')

  const ticketed = versionFor(first.names, { id: 'w4', name: 'ABC-1234 cart' }, TICKETS)
  const keysGone = versionFor(ticketed.names, { id: 'w4', name: 'ABC-1234 cart' }, WS)
  assert.equal(keysGone.name, 'ABC-1234', 'nor keys taken away')

  const twin = versionFor(first.names, { id: 'w2', name: 'Checkout' }, WS)
  assert.equal(twin.name, 'ws-checkout-2', 'two workspaces with one name never share a version')

  const afterPending = versionFor({}, { id: 'w3', name: 'Checkout' }, WS, ['ws-checkout'])
  assert.equal(afterPending.name, 'ws-checkout-2', 'a version waiting to be deleted is not reused')
})

test('two workspaces of one ticket get ABC-1234 and ABC-1234-2; a pending one is never reused', () => {
  const one = versionFor({}, { id: 'w1', name: 'ABC-1234 cart' }, TICKETS)
  const two = versionFor(one.names, { id: 'w2', name: 'cart again', branch: 'bugfix/abc-1234' }, TICKETS)
  assert.deepEqual(two.names, { w1: 'ABC-1234', w2: 'ABC-1234-2' })
  const pending = versionFor({}, { id: 'w3', name: 'ABC-1234' }, TICKETS, ['abc-1234'])
  assert.equal(pending.name, 'ABC-1234-2')
})

test('every ticket key the setup view takes is a key a name is made with', () => {
  assert.equal(MAX_TICKET_KEY, SETTINGS_MAX_TICKET_KEY)
  assert.equal(MAX_TICKET_KEYS, SETTINGS_MAX_TICKET_KEYS)
  for (const typed of ['ABC', 'abc shop', 'X1, Y2', 'K'.repeat(MAX_TICKET_KEY), Array.from({ length: MAX_TICKET_KEYS }, (_, i) => `K${i}`).join(' ')]) {
    const check = checkSetting('ticketKeys', typed)
    assert.ok(check.ok, typed)
    assert.deepEqual(ticketKeysOf(check.value), check.value, typed)
  }
  // A value the setting would refuse brings no key: never a ticket from a guess.
  assert.deepEqual(ticketKeysOf(['abc', 'A-B', 7, 'ABC', 'ABC']), ['ABC'])
  assert.deepEqual(ticketKeysOf('ABC'), [])
  assert.deepEqual(ticketKeysOf(undefined), [])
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
