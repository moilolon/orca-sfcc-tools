// The check of the built site: what it refuses and what it lets through. Every host and path here
// is invented.
import { assert, test } from 'orca/testing'
import { deflateSync } from 'node:zlib'
import { allowedHost, findLeaks, packedData, secretValues } from './check-site'

const rules = (text: string, secrets: string[] = [], allowed: string[] = []) =>
  findLeaks(text, secrets, allowed).map((finding) => finding.rule)

test('refuses local paths', () => {
  assert.deepEqual(rules('in C:\\work\\repo'), ['a drive letter'])
  assert.deepEqual(rules('in d:/work/repo'), ['a drive letter'])
  assert.deepEqual(rules('JSON-escaped C:\\\\work'), ['a drive letter'])
  assert.deepEqual(rules('in /home/someone/repo'), ['a home folder'])
  assert.deepEqual(rules('in /Users/someone/repo'), ['a home folder'])
  assert.deepEqual(rules('under Developer'), ['a local folder'])
})

test('lets ordinary text through', () => {
  assert.deepEqual(rules('a:hover { } x: 1; https://github.com/x/y and `\\\\?\\C:\\…` as a placeholder'), [])
  assert.deepEqual(rules('dw.order.calculate, jquery.min.js, window.app, seen.json'), [])
  assert.deepEqual(rules('<svg xmlns="http://www.w3.org/2000/svg">'), [])
})

test('refuses any host but the allowed ones', () => {
  assert.deepEqual(rules('see https://abcd-001.sandbox.invented.net/on/demandware.store'), ['a host not allowed'])
  assert.deepEqual(rules('host shop.invented.com'), ['a host not allowed'])
  assert.deepEqual(rules('http://www.w3.org/TR/xml'), ['a host not allowed'])
  assert.deepEqual(rules('https://sandbox.example.com/x https://developer.salesforce.com/docs'), [])
  assert.deepEqual(rules('https://orca.dev/plugins/x https://moilolon.github.io/orca-sfcc-tools/'), [])
  assert.deepEqual(rules('http://lunrjs.com'), ['a host not allowed'])
  assert.deepEqual(rules('http://lunrjs.com', [], ['lunrjs.com']), [])
  assert.ok(allowedHost('GitHub.com'))
  assert.ok(!allowedHost('example.com.invented.net'))
})

test('refuses a dw.json value in any letter case, and says where but never what', () => {
  const findings = findLeaks('line one\nthe ClientSecretValue here', ['clientsecretvalue'])
  assert.deepEqual(findings, [{ line: 2, rule: 'a dw.json value' }])
  assert.deepEqual(secretValues({ hostname: 'x.example.com', 'client-id': 'abc', nested: [{ password: 'long-enough' }], port: 443 }), [
    'x.example.com',
    'long-enough'
  ])
})

test('unpacks the data TypeDoc deflates into its scripts', () => {
  const packed = deflateSync(Buffer.from('{"rows":[{"name":"C:/work"}]}')).toString('base64')
  const data = packedData(`window.searchData = "${packed}";`)
  assert.deepEqual(data, ['{"rows":[{"name":"C:/work"}]}'])
  assert.deepEqual(rules(data[0]), ['a drive letter'])
})
