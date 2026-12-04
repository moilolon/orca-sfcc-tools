// The check of the built site: what it refuses and what it lets through. Every host, path and name
// here is invented.
import { assert, test } from 'orca/testing'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { allowedHost, checkSite, findLeaks, forbiddenOf, hostEnding, packedData, unescaped } from './check-site'
import type { Forbidden } from './check-site'

const rules = (text: string, forbidden: Forbidden[] = [], allowed: string[] = []) =>
  findLeaks(text, forbidden, allowed).map((finding) => finding.rule)

const MACHINE = forbiddenOf({
  user: 'zed.example-user',
  home: '/home/zed.example-user',
  paths: ['/home/zed.example-user/Invented Folder/orca-sfcc-tools', '/tmp'],
  extra: 'Secret-Shop; ab'
})

test('refuses a local path, written plainly or escaped', () => {
  assert.deepEqual(rules('in C:\\work\\repo'), ['a drive letter'])
  assert.deepEqual(rules('in d:/work/repo'), ['a drive letter'])
  assert.deepEqual(rules('JSON-escaped C:\\\\work'), ['a drive letter'])
  assert.deepEqual(rules('escaped twice C:\\\\\\\\Users\\\\\\\\x'), ['a drive letter', 'a local folder'])
  assert.deepEqual(rules('C:\\/x and C://x'), ['a drive letter', 'a drive letter'])
  assert.deepEqual(rules('percent C%3A%5Cwork'), ['a drive letter'])
  assert.deepEqual(rules('in /home/someone/repo'), ['a local folder'])
  assert.deepEqual(rules('in /Users/someone/repo'), ['a local folder'])
  assert.deepEqual(rules('in \\Users\\someone'), ['a local folder'])
  assert.deepEqual(rules('in %2FUsers%2Fsomeone'), ['a local folder'])
  assert.deepEqual(rules('in \\u002ftmp\\u002fx'), ['a local folder'])
  for (const folder of ['/tmp/x', '/var/folders/x', '/private/var/x', '/opt/x', '/mnt/c/x']) {
    assert.deepEqual(rules(folder), ['a local folder'], folder)
  }
})

test('lets ordinary text through', () => {
  assert.deepEqual(rules('a:hover { } x: 1; https://github.com/x/y and `\\\\?\\C:\\…` as a placeholder'), [])
  assert.deepEqual(rules('dw.order.calculate, jquery.min.js, window.app, seen.json, item.id, README.md'), [])
  assert.deepEqual(rules('request.session.id, Site.current.ID, 6.3, e.g. this, a.b'), [])
  assert.deepEqual(rules('<svg xmlns="http://www.w3.org/2000/svg">'), [])
  assert.deepEqual(rules('options/tmp is a word, not a folder'), [])
})

test('refuses any host but the allowed ones, with or without a scheme', () => {
  assert.deepEqual(rules('see https://abcd-001.sandbox.invented.net/on/demandware.store'), ['a host not allowed'])
  for (const host of ['shop.invented.com', 'shop.invented.it', 'invented.nl', 'invented.ch', 'invented.co', 'a.invented.cloud']) {
    assert.deepEqual(rules(`host ${host} here`), ['a host not allowed'], host)
  }
  assert.deepEqual(rules('http://www.w3.org/TR/xml'), ['a host not allowed'])
  assert.deepEqual(rules('https://sandbox.example.com/x https://developer.salesforce.com/docs'), [])
  assert.deepEqual(rules('https://orca.dev/plugins/x https://moilolon.github.io/orca-sfcc-tools/'), [])
  assert.deepEqual(rules('http://lunrjs.com'), ['a host not allowed'])
  assert.deepEqual(rules('http://lunrjs.com', [], ['lunrjs.com']), [])
  assert.ok(allowedHost('GitHub.com'))
  assert.ok(!allowedHost('example.com.invented.net'))
  assert.ok(hostEnding('it') && hostEnding('com') && !hostEnding('id') && !hostEnding('js') && !hostEnding('IT'))
})

test('the machine: its user, home, paths and folder names, never the generic or public ones', () => {
  const values = MACHINE.map((entry) => `${entry.kind}:${entry.value}`)
  assert.ok(values.includes('name:zed.example-user'))
  assert.ok(values.includes('path:/home/zed.example-user'))
  assert.ok(values.includes('path:/home/zed.example-user/Invented Folder/orca-sfcc-tools'))
  assert.ok(values.includes('name:Invented Folder'))
  assert.ok(values.includes('name:Secret-Shop'))
  for (const generic of ['name:home', 'name:orca-sfcc-tools', 'name:tmp', 'path:/tmp', 'name:ab']) {
    assert.ok(!values.includes(generic), generic)
  }
  assert.deepEqual(rules('by Zed.Example-User today', MACHINE), ['a name of this machine'])
  assert.deepEqual(rules('in Invented Folder', MACHINE), ['a name of this machine'])
  assert.deepEqual(rules('in invented folder', MACHINE), [], 'a folder name keeps its case')
  assert.deepEqual(rules('a secret-shop build', MACHINE), ['a name of this machine'])
  assert.deepEqual(rules('a secret-shopping list', MACHINE), [], 'a name is a whole word')
  assert.deepEqual(
    rules('"\\\\home\\\\zed.example-user\\\\Invented Folder\\\\orca-sfcc-tools"', MACHINE).sort(),
    ['a local folder', 'a name of this machine', 'a name of this machine', 'a path of this machine', 'a path of this machine']
  )
  assert.deepEqual(rules('https://github.com/moilolon/orca-sfcc-tools', MACHINE), [])
})

test('says where but never what', () => {
  const findings = findLeaks('line one\nthe host shop.invented.com here')
  assert.deepEqual(findings, [{ line: 2, rule: 'a host not allowed' }])
})

test('undoes escapes and keeps the lines', () => {
  assert.equal(unescaped('a\\/b \\\\c %2Fd %C3%A9 \\u002fe'), 'a/b \\c /d é /e')
  assert.equal(unescaped('one%0Atwo').split('\n').length, 1)
})

test('unpacks the data TypeDoc deflates into its scripts, and says when it cannot', () => {
  const packed = deflateSync(Buffer.from('{"rows":[{"name":"C:/work"}]}')).toString('base64')
  const { data, failed } = packedData(`window.searchData = "${packed}";`)
  assert.deepEqual(data, ['{"rows":[{"name":"C:/work"}]}'])
  assert.equal(failed, 0)
  assert.deepEqual(rules(data[0]), ['a drive letter'])
  assert.deepEqual(packedData('window.searchData = "not deflate";'), { data: [], failed: 1 })
})

function site(files: Record<string, string>): string {
  const folder = mkdtempSync(join(tmpdir(), 'check-site-test-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}

const pack = (text: string) => deflateSync(Buffer.from(text)).toString('base64')
const CLEAN = {
  'index.html': '<p>home</p>',
  'reference/assets/navigation.js': `window.navigationData = "${pack('[{"text":"core/b2c"}]')}"`,
  'reference/assets/search.js': `window.searchData = "${pack('{"rows":[]}')}"`,
  'reference/assets/hierarchy.js': `window.hierarchyData = "${pack('{}')}"`
}

test('checkSite reads every file and the packed data inside them', () => {
  const clean = site(CLEAN)
  const leaky = site({ ...CLEAN, 'reference/assets/search.js': `window.searchData = "${pack('{"p":"/home/zed.example-user/x"}')}"` })
  const empty = site({ ...CLEAN, 'reference/assets/navigation.js': 'window.navigationData = []' })
  const broken = site({ ...CLEAN, 'reference/assets/hierarchy.js': 'window.hierarchyData = "!!"' })
  const missing = site({ 'index.html': '<p>/opt/x</p>' })
  try {
    assert.deepEqual(checkSite(clean, MACHINE), [])
    assert.deepEqual(checkSite(leaky, MACHINE).sort(), [
      'reference/assets/search.js (packed data): a local folder',
      'reference/assets/search.js (packed data): a name of this machine',
      'reference/assets/search.js (packed data): a path of this machine'
    ])
    assert.deepEqual(checkSite(empty, MACHINE), ['reference/assets/navigation.js: no packed data found'])
    assert.deepEqual(checkSite(broken, MACHINE), ['reference/assets/hierarchy.js: packed data that cannot be decoded'])
    assert.deepEqual(checkSite(missing, MACHINE), [
      'index.html:1: a local folder',
      'reference/assets/navigation.js: missing',
      'reference/assets/search.js: missing',
      'reference/assets/hierarchy.js: missing'
    ])
  } finally {
    for (const folder of [clean, leaky, empty, broken, missing]) rmSync(folder, { recursive: true, force: true })
  }
})

test('the script, as the workflow runs it, scans the packed data and prints where, never what', () => {
  const runnerTemp = mkdtempSync(join(tmpdir(), 'check-site-main-'))
  const siteOf = (files: Record<string, string>) => {
    const folder = join(runnerTemp, 'orca-sfcc-tools-docs', 'site')
    rmSync(folder, { recursive: true, force: true })
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(folder, name, '..'), { recursive: true })
      writeFileSync(join(folder, name), text)
    }
  }
  const run = () =>
    spawnSync(process.execPath, [join(import.meta.dirname, 'check-site.ts')], {
      env: { ...process.env, RUNNER_TEMP: runnerTemp, CHECK_SITE_FORBIDDEN: 'Secret-Shop' },
      encoding: 'utf8'
    })
  try {
    siteOf(CLEAN)
    const clean = run()
    assert.equal(clean.status, 0, clean.stderr)
    assert.match(clean.stdout, /^check-site: 4 files, nothing found/)
    siteOf({ ...CLEAN, 'reference/assets/search.js': `window.searchData = "${pack('{"rows":[{"c":"Secret-Shop"}]}')}"` })
    const leaky = run()
    assert.equal(leaky.status, 1)
    assert.match(leaky.stderr, /reference\/assets\/search\.js \(packed data\): a name of this machine/)
    assert.ok(!`${leaky.stdout}${leaky.stderr}`.includes('Secret-Shop'))
  } finally {
    rmSync(runnerTemp, { recursive: true, force: true })
  }
})
