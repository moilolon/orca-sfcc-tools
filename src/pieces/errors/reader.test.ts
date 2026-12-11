// Parsing what `b2c logs get --json` prints: the timestamp, the order, the pipe fields, the logger,
// the text and the frames of the trace. Over invented entries only.
import { assert, test } from 'orca/testing'
import { cartError, importError, jobError, LOGS_GET, nullError, paymentError, templateError } from './fixtures/logs'
import { DEFAULT_SETTINGS, LOG_FILES } from '../../core/settings'
import { ERROR_LEVELS, filtersOf, isServiceFile, parseFrame, parseLogEntries, parseMessage, parseTimestamp, readEntry, serviceParts, servicePairs } from './reader'
import { BODIES, bodyNamesLogger, contextShaped, MARKER, mentionsService, ODD_SERVICE, oddComm, repeatNotice, serviceComm, serviceHead, serviceLog, SERVICE_FILE, unknownShape } from './fixtures/service'

test('parseTimestamp reads the GMT form b2c prints, and nothing else', () => {
  assert.equal(parseTimestamp('2026-11-26 10:15:02.123 GMT'), Date.UTC(2026, 10, 26, 10, 15, 2, 123))
  assert.equal(parseTimestamp('2026-11-26 10:15:02 GMT'), Date.UTC(2026, 10, 26, 10, 15, 2, 0))
  assert.equal(parseTimestamp('2026-11-26 10:15:02.5 GMT'), Date.UTC(2026, 10, 26, 10, 15, 2, 500))
  assert.equal(parseTimestamp(' 2026-01-02 03:04:05.006 GMT '), Date.UTC(2026, 0, 2, 3, 4, 5, 6))
  for (const bad of ['', 'yesterday', '2026-11-31 10:00:00.000 GMT', '26/11/2026 10:15', 42, null, undefined]) {
    assert.equal(parseTimestamp(bad), null, String(bad))
  }
})

test('parseLogEntries sorts by time, drops what cannot be read and never keeps raw', () => {
  const entries = parseLogEntries(LOGS_GET)
  assert.equal(entries.length, LOGS_GET.entries.length)
  const times = entries.map((entry) => entry.timestamp)
  assert.deepEqual(times, [...times].sort((a, b) => a - b))
  assert.equal(entries[0].timestamp, Date.UTC(2026, 10, 25, 23, 59, 58, 1))
  for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['bytes', 'file', 'level', 'message', 'timestamp'])
  // The size is the entry's in its file: its raw line.
  assert.equal(entries[0].bytes, new TextEncoder().encode(LOGS_GET.entries[1].raw).length)

  const mixed = {
    entries: [
      { file: 'a.log', timestamp: 'not a time', level: 'ERROR', message: 'x' },
      { file: 'a.log', timestamp: '2026-11-26 10:00:00.000 GMT', level: 'ERROR' },
      null,
      'text',
      { timestamp: '2026-11-26 10:00:00.000 GMT', message: 'kept' }
    ]
  }
  assert.deepEqual(parseLogEntries(mixed), [{ file: '', timestamp: Date.UTC(2026, 10, 26, 10), level: '', message: 'kept', bytes: 4 }])
  for (const nothing of [null, undefined, {}, { entries: 'x' }, [], 'x']) assert.deepEqual(parseLogEntries(nothing), [])
})

test('parseLogEntries keeps only the levels asked for, in any letter case', () => {
  const at = '2026-11-26 10:00:00.000 GMT'
  const answer = {
    entries: ['ERROR', 'WARN', 'INFO', 'fatal', 'DEBUG', 'Error', ''].map((level) => ({ file: 'custom-cart-blade0.log', timestamp: at, level, message: level || 'none', raw: `[${at}] ${level} é` }))
  }
  assert.deepEqual(parseLogEntries(answer, { levels: ['ERROR', 'FATAL'] }).map((entry) => entry.level), ['ERROR', 'fatal', 'Error'])
  assert.equal(parseLogEntries(answer).length, 7, 'without levels, every entry')
  // A size in bytes, not characters.
  assert.equal(parseLogEntries(answer)[0].bytes, `[${at}] ERROR `.length + 2)
})

test('parseLogEntries keeps the order b2c gave for two entries of the same millisecond', () => {
  const at = '2026-11-26 10:00:00.000 GMT'
  const entries = parseLogEntries({ entries: [{ timestamp: at, message: 'first' }, { timestamp: at, message: 'second' }] })
  assert.deepEqual(entries.map((entry) => entry.message), ['first', 'second'])
})

test('parseMessage takes the pipe fields, the logger and the text from the first line', () => {
  const parsed = parseMessage(cartError({ at: '2026-11-26 10:15:02.123 GMT' }).message)
  assert.deepEqual(parsed.fields, ['PipelineCallServlet', '1186012345', 'Sites-Example-Site', 'Cart-AddProduct', 'PipelineCall', 'k3Jd8sLq0aZx2Vb7Nn4Mc1Pq'])
  assert.equal(parsed.site, 'Sites-Example-Site')
  assert.equal(parsed.pipeline, 'Cart-AddProduct')
  assert.equal(parsed.logger, 'system.core')
  assert.match(parsed.text, /^ISH-CORE-2368 Error executing script/)
  assert.ok(!parsed.text.includes('Sites-Example-Site|'), 'the fields are not in the text')

  const custom = parseMessage(paymentError('2026-11-26 09:00:00.500 GMT', '00012345', 'jane.doe@example.com', '59.90').message)
  assert.equal(custom.logger, 'custom.PaymentService')
  assert.match(custom.text, /^Payment authorization failed/, 'the level and the dash are dropped')
  assert.deepEqual(custom.frames, [])
  assert.deepEqual(custom.trace, [])

  const noSession = parseMessage(jobError('2026-11-25 23:59:58.001 GMT').message)
  assert.deepEqual(noSession.fields, ['JobThread', '2201', 'Sites-Example-Site', 'ExportOrders', 'JobExecutor', ''])
  assert.equal(noSession.logger, 'system.job')
  assert.equal(noSession.pipeline, 'ExportOrders')
})

test('parseMessage drops a system logger’s context: the site, the kind of request, the session and the request are not the text', () => {
  const parsed = parseMessage(templateError({ at: '2026-11-26 10:15:02.123 GMT' }).message)
  assert.equal(parsed.text, 'Error in template script.')
  assert.equal(parsed.pipeline, 'Search-Show')
  assert.equal(parsed.site, 'Sites-Example-Site')
  // The compiled template's logger without its hash, its escapes read back.
  assert.equal(parsed.logger, 'org.apache.jsp.isml2jsp.cartridges.app_example.default_.search.searchResults_jsp')

  const fields = 'PipelineCallServlet|1|Sites-Example-Site|Cart-Show|PipelineCall|aB3dE_9xQz'
  const cases: [string, string, string][] = [
    // A code of the platform before the context stays, as the start of the text.
    [`${fields} system.core ISH-CORE-2368 Sites-Example-Site STOREFRONT aB3dE_9xQz Zx8Kq2LmBAAB_-0-00 123 - Exception occurred during request processing`, 'system.core', 'ISH-CORE-2368 Exception occurred during request processing'],
    // The organisation's site, in the business manager.
    ['PipelineCallServlet|1|Sites-Site|ViewExample-Start|PipelineCall|aB3dE_9xQz example.template.TemplateMgr Sites-Site BUSINESSMGR aB3dE_9xQz Zx8Kq2LmBAAB_-0-00 123 - Requested template \'x\' not found', 'example.template.TemplateMgr', "Requested template 'x' not found"],
    // A plain thread name, and a context with nothing but its number, or nothing at all.
    ['http-nio-192.0.2.10-10263-exec-7 example.auth.TokenService - - - - 123456 - Error refreshing token', 'example.auth.TokenService', 'Error refreshing token'],
    ['http-nio-192.0.2.10-10263-exec-7 example.auth.FailureHandler - BUSINESSMGR aB3dE_9xQz 1a2b3c4d5e 123456 - Unexpected error occurred', 'example.auth.FailureHandler', 'Unexpected error occurred'],
    ['SomeFilter-Thread example.template.Compiled - - - - - - The following message was repeated', 'example.template.Compiled', 'The following message was repeated']
  ]
  for (const [line, logger, text] of cases) {
    const each = parseMessage(line)
    assert.equal(each.logger, logger, line)
    assert.equal(each.text, text, line)
  }
  assert.equal(parseMessage(cases[1][0]).pipeline, 'ViewExample-Start', 'the organisation’s site is a site')
  assert.deepEqual(parseMessage(cases[2][0]).fields, ['http-nio-192.0.2.10-10263-exec-7'], 'the thread is never the logger')
  assert.equal(parseMessage(cases[2][0]).pipeline, null)
  // Words that only look like a context stay in the text.
  assert.equal(parseMessage(`${fields} custom.Cart - - - - 5 - five dashes`).text, '- - - 5 - five dashes', 'a custom logger writes no context')
  assert.equal(parseMessage(`${fields} system.core Sites-Example-Site is not a context`).text, 'Sites-Example-Site is not a context')
})

test('parseMessage reads a custom logger with or without a category, and drops its empty brackets', () => {
  const plain = parseMessage(nullError('2026-11-26 10:15:02.123 GMT').message)
  assert.equal(plain.logger, 'custom')
  assert.equal(plain.text, 'Cannot read property "price" from null')
  assert.equal(plain.pipeline, 'Cart-Show')
  const category = parseMessage('PipelineCallServlet|1|Sites-Example-Site|Cart-Show|PipelineCall|abc custom.isml [] TypeError: boom ([Template:cart/cart:${pdict.total}]#12)')
  assert.equal(category.logger, 'custom.isml')
  assert.equal(category.text, 'TypeError: boom ([Template:cart/cart:${pdict.total}]#12)')
  // Brackets that hold something are the text's own; `custom` with none is a word.
  assert.equal(parseMessage('Thread|1|Sites-A-Site|Home-Show|PipelineCall|abc custom.Cart [Basket] failed').text, '[Basket] failed')
  const word = parseMessage('Thread|1|Sites-A-Site|Home-Show|PipelineCall|abc custom attribute missing')
  assert.equal(word.logger, null)
  assert.equal(word.text, 'custom attribute missing')
  // A logger found after the fields is the logger: `custom [x]` later in the text is not.
  const later = parseMessage('Thread|1|Sites-A-Site|Home-Show|PipelineCall|abc example.Service attribute custom [x] missing')
  assert.equal(later.logger, 'example.Service')
  assert.equal(later.text, 'attribute custom [x] missing')
})

test('parseMessage reads a job’s thread, spaces included: its name and step stand in for the pipeline', () => {
  const job = parseMessage(importError('2026-11-26 10:15:02.123 GMT').message)
  assert.deepEqual(job.fields, ['CustomJobThread', '5678', 'Import Example - Daily', 'ImportExample-Merge(*_main_*)', '77'])
  assert.equal(job.logger, 'system.core')
  assert.equal(job.pipeline, 'Import Example - Daily / ImportExample-Merge(*_main_*)')
  assert.equal(job.site, 'Sites-Site')
  assert.equal(job.text, '[MsgID-9f3a6c21e4] Internal runtime exception: example.orm.LockingException: Locking failure.')
  assert.equal(job.frames.length, 2)
  const custom = parseMessage('CustomJobThread|42|Example Index - NA|IndexProducts custom.search [] Job [ExampleIndex] - An error occurred during the job.')
  assert.equal(custom.logger, 'custom.search')
  assert.equal(custom.pipeline, 'Example Index - NA / IndexProducts')
  assert.equal(custom.text, 'Job [ExampleIndex] - An error occurred during the job.')
  assert.equal(parseMessage('SystemJobThread|42|example-cleanup example.Cleanup Sites-Site JOB 1a2b 3c4d 5 - text').pipeline, 'example-cleanup', 'a job with no step')
  // A thread that is neither a request's nor a job's names no pipeline.
  const filter = parseMessage('SomeFilter-Thread custom.isml [] The following message was repeated: TypeError: boom')
  assert.deepEqual([filter.logger, filter.pipeline, filter.text], ['custom.isml', null, 'The following message was repeated: TypeError: boom'])
  assert.equal(parseMessage('Thread|12|Name|Step example.Service Sites-Site JOB 1a2b 3c4d 5 - text').pipeline, null, 'not a job’s thread')
  assert.equal(parseMessage('CustomJobThread|x|Name|Step example.Service Sites-Site JOB 1a2b 3c4d 5 - text').pipeline, null, 'no thread number')
})

test('parseMessage reads a first line with no fields or no logger as text', () => {
  assert.deepEqual(parseMessage('Something broke'), { fields: [], site: null, pipeline: null, logger: null, text: 'Something broke', trace: [], frames: [] })
  const noLogger = parseMessage('Thread|1|Sites-A-Site|Home-Show|PipelineCall|abc plain words here')
  assert.equal(noLogger.logger, null)
  assert.equal(noLogger.text, 'plain words here')
  const pipeInText = parseMessage('Thread|1|Sites-A-Site|Home-Show|PipelineCall|abc custom.X value a|b failed')
  assert.equal(pipeInText.logger, 'custom.X')
  assert.equal(pipeInText.text, 'value a|b failed')
  assert.equal(parseMessage('').text, '')
  assert.deepEqual(parseMessage('line one\r\nline two').trace, ['line two'])
})

test('parseMessage takes the trace and its frames, top first, script and Java alike', () => {
  const parsed = parseMessage(cartError({ at: '2026-11-26 10:15:02.123 GMT' }).message)
  assert.equal(parsed.trace[0], 'System Information')
  assert.deepEqual(parsed.frames, [
    { file: 'app_example/cartridge/scripts/helpers/cartHelper.js', function: 'calculateLineTotal', line: 118, script: true },
    { file: 'app_example/cartridge/scripts/helpers/cartHelper.js', function: 'addProductToCart', line: 64, script: true },
    { file: 'app_example/cartridge/controllers/Cart.js', function: 'addProduct', line: 42, script: true },
    { file: 'ScriptRunner.java', function: 'example.engine.ScriptRunner.call', line: 210, script: false },
    { file: 'RequestHandler.java', function: 'example.engine.RequestHandler.handle', line: 57, script: false }
  ])
})

test('parseFrame reads each form of a frame, and refuses other lines', () => {
  assert.deepEqual(parseFrame('\tat app_x/cartridge/scripts/a.js:12 (run)'), { file: 'app_x/cartridge/scripts/a.js', function: 'run', line: 12, script: true })
  assert.deepEqual(parseFrame('  at /app_x/cartridge/scripts/a.ds:7'), { file: 'app_x/cartridge/scripts/a.ds', function: null, line: 7, script: true })
  assert.deepEqual(parseFrame('at app_x/cartridge/templates/default/a.isml'), { file: 'app_x/cartridge/templates/default/a.isml', function: null, line: null, script: true })
  assert.deepEqual(parseFrame('\tat app_x/cartridge/scripts/a.js#30 ()'), { file: 'app_x/cartridge/scripts/a.js', function: null, line: 30, script: true })
  assert.deepEqual(parseFrame('\tat example.A.b(A.java:3)'), { file: 'A.java', function: 'example.A.b', line: 3, script: false })
  assert.deepEqual(parseFrame('\tat example.A.<init>(Native Method)'), { file: 'Native Method', function: 'example.A.<init>', line: null, script: false })
  for (const line of ['Stack trace', 'System Information', 'at', '\tat ', 'URI: /on/demandware.store/x', 'what is at stake']) assert.equal(parseFrame(line), null, line)
})

test('every log file the setup view offers is read as it is, and the default is the reader’s', () => {
  for (const file of LOG_FILES) assert.deepEqual(filtersOf([file]), [file], file)
  assert.deepEqual(filtersOf(LOG_FILES), [...LOG_FILES])
  assert.deepEqual(filtersOf(null), [...DEFAULT_SETTINGS.errorsFilter])
  // A read keeps only these levels, so a file offered must be one the platform writes them to.
  assert.deepEqual([...ERROR_LEVELS].sort(), ['ERROR', 'FATAL'])
})

test('filtersOf keeps plain prefixes and falls back to the error logs', () => {
  assert.deepEqual(filtersOf('error,customerror'), ['error', 'customerror'])
  assert.deepEqual(filtersOf(' error , custom-cart  customerror,error'), ['error', 'custom-cart', 'customerror'])
  assert.deepEqual(filtersOf('error,--server,-x,a b&c'), ['error', 'a'])
  for (const nothing of ['', '  ', ',', '&&', 42, null]) assert.deepEqual(filtersOf(nothing), ['error', 'customerror'], String(nothing))
})

const SERVICE_AT = '2026-11-26 10:15:02.123 GMT'

test('a service entry is told by its logger in any file, or by its file whatever its logger, and hands on only tokens', () => {
  for (const thread of ['request', 'plain', 'job'] as const) {
    const read = readEntry(serviceHead({ at: SERVICE_AT, thread }))
    assert.deepEqual(read, { kind: 'service', service: { logger: 'custom.service.example.payment.HEAD', service: 'example.payment', category: 'HEAD', pairs: [['status', 'ERROR'], ['errorCode', '500']] } }, thread)
  }
  // Its logger makes it one in a custom error file too.
  assert.equal(readEntry(serviceHead({ at: SERVICE_AT, file: 'customerror-blade0-1-appserver-20261126.log' })).kind, 'service')
  // A service log's entry whose logger cannot be found, or is a system logger's: its pairs alone.
  assert.deepEqual(readEntry(unknownShape(SERVICE_AT)), { kind: 'service', service: { logger: null, service: null, category: null, pairs: [['status', 'ERROR'], ['errorCode', '503']] } })
  assert.deepEqual(readEntry(repeatNotice(SERVICE_AT, 'system')), { kind: 'service', service: { logger: null, service: null, category: null, pairs: [['status', 'ERROR'], ['errorCode', '500']] } })
  // The same notice in an error file is an error of the log, read as before.
  assert.equal(readEntry(repeatNotice(SERVICE_AT, 'system', 'error-blade0-1-appserver-20261126.log')).kind, 'error')
  assert.equal(readEntry(repeatNotice(SERVICE_AT, 'service')).kind, 'service')
  // A payload is left out whatever its level; a LOG line keeps no word of its text.
  for (const level of ['INFO', 'ERROR']) assert.deepEqual(readEntry(serviceComm(SERVICE_AT, { level })), { kind: 'payload' })
  assert.deepEqual(readEntry(serviceLog(SERVICE_AT)), { kind: 'service', service: { logger: 'custom.service.example.payment.LOG', service: 'example.payment', category: 'LOG', pairs: [] } })
  // Names are matched as written: `custom.Service` and `custom.services` are no service's.
  assert.equal(readEntry({ file: 'customerror-x.log', message: 'PipelineCallServlet|1|Sites-A-Site|Cart-Show|PipelineCall|s custom.Service [] status=ERROR errorMessage=x' }).kind, 'error')
  assert.equal(readEntry({ file: 'customerror-x.log', message: 'PipelineCallServlet|1|Sites-A-Site|Cart-Show|PipelineCall|s custom.services.Tax [] status=ERROR errorMessage=x' }).kind, 'error')
  assert.equal(readEntry({ file: SERVICE_FILE, message: 'PipelineCallServlet|1|Sites-A-Site|Cart-Show|PipelineCall|s custom.service.x.comm [] body' }).kind, 'service', 'a lower-case comm is no category')
  assert.ok(isServiceFile(SERVICE_FILE) && isServiceFile(`logs/${SERVICE_FILE}`) && !isServiceFile('customerror-service-x.log'))
  for (const body of Object.values(BODIES)) {
    const read = readEntry(serviceHead({ at: SERVICE_AT, body }))
    assert.ok(!JSON.stringify(read).includes(MARKER), body)
    assert.deepEqual(read.kind === 'service' && read.service.pairs, [['status', 'ERROR'], ['errorCode', '500']], body)
  }
})

test('a service logger’s id and category, and the pairs of its first line before errorMessage=', () => {
  assert.deepEqual(serviceParts('custom.service.example.payment.HEAD'), { service: 'example.payment', category: 'HEAD' })
  assert.deepEqual(serviceParts('custom.service.example.lookup'), { service: 'example.lookup', category: null }, 'no category')
  assert.deepEqual(serviceParts('custom.service.HEAD'), { service: 'HEAD', category: null })
  assert.deepEqual(serviceParts('custom.service.a.b.c.LOG'), { service: 'a.b.c', category: 'LOG' })
  assert.deepEqual(serviceParts('custom.service.zahlung-ü:v2.HEAD'), { service: 'zahlung-ü:v2', category: 'HEAD' })
  assert.deepEqual(servicePairs('service=x status=ERROR errorCode=E-12.a unavailableReason=RATE_LIMITED errorMessage=status=OK errorCode=1'), [['status', 'ERROR'], ['errorCode', 'E-12.a'], ['unavailableReason', 'RATE_LIMITED']])
  assert.deepEqual(servicePairs('unavailableReason=TIMEOUT errorCode=1 status=SERVICE_UNAVAILABLE'), [['status', 'SERVICE_UNAVAILABLE'], ['errorCode', '1'], ['unavailableReason', 'TIMEOUT']], 'in their order, whatever the line’s')
  // Only tokens: a value with another character, too long, or empty is dropped; the first of a key counts.
  assert.deepEqual(servicePairs(`status=ERR"OR errorCode=${'9'.repeat(65)} unavailableReason=`), [])
  assert.deepEqual(servicePairs('status=ERROR status=OK xstatus=BAD myerrorCode=7'), [['status', 'ERROR']])
  assert.deepEqual(servicePairs('errorMessage= status=ERROR'), [], 'nothing from errorMessage= on')
})

test('a body or a LOG line’s text shaped like a logger’s context never hides a service logger whose id is no token', () => {
  for (const file of ['customerror-blade0-1-appserver-20261126.log', SERVICE_FILE]) {
    const head = readEntry(serviceHead({ at: SERVICE_AT, service: ODD_SERVICE, body: contextShaped(), file }))
    assert.deepEqual(head, { kind: 'service', service: { logger: `custom.service.${ODD_SERVICE}.HEAD`, service: ODD_SERVICE, category: 'HEAD', pairs: [['status', 'ERROR'], ['errorCode', '500']] } }, file)
    assert.deepEqual(readEntry(serviceHead({ at: SERVICE_AT, service: ODD_SERVICE, body: contextShaped(' status=FAKE errorCode=999'), file })), head, `${file}: nothing after errorMessage= counts`)
    for (const thread of ['request', 'plain', 'job'] as const) {
      const log = readEntry(serviceLog(SERVICE_AT, { service: ODD_SERVICE, thread, text: contextShaped(' status=ERROR') }))
      assert.deepEqual(log, { kind: 'service', service: { logger: `custom.service.${ODD_SERVICE}.LOG`, service: ODD_SERVICE, category: 'LOG', pairs: [['status', 'ERROR']] } }, thread)
    }
    assert.deepEqual(readEntry(oddComm(SERVICE_AT, file)), { kind: 'payload' }, `${file}: a payload stays out`)
  }
})

test('a service logger named in a body or in a sentence is never an entry’s logger', () => {
  // In a service log, on a thread the reader does not know: its pairs alone, never the named logger; a COMM named is no payload.
  for (const category of ['HEAD', 'COMM'] as const) {
    const read = readEntry(bodyNamesLogger(SERVICE_AT, category))
    assert.deepEqual(read, { kind: 'service', service: { logger: null, service: null, category: null, pairs: [['status', 'ERROR'], ['errorCode', '502']] } }, category)
    assert.ok(!JSON.stringify(read).includes(MARKER))
  }
  // In an error file, an entry with no logger of its own that mentions one stays what it was, to the
  // byte. (With brackets after the name, parseMessage reads it as the entry's logger: row 1 of the table.)
  const entry = mentionsService(SERVICE_AT)
  assert.deepEqual(readEntry(entry), { kind: 'error', parsed: parseMessage(entry.message) })
})

// readEntry's table, one test per row (see the comment over readEntry).
const CUSTOM_ERRORS = 'customerror-blade0-1-appserver-20261126.log'
const ERRORS = 'error-blade0-1-appserver-20261126.log'

test('row 1: the logger parseMessage reads is a service’s and stands in the head: a service’s entry, whatever its thread', () => {
  for (const thread of ['request', 'plain', 'spaced', 'job'] as const) {
    const read = readEntry(serviceHead({ at: SERVICE_AT, thread, file: CUSTOM_ERRORS }))
    assert.deepEqual(read, { kind: 'service', service: { logger: 'custom.service.example.payment.HEAD', service: 'example.payment', category: 'HEAD', pairs: [['status', 'ERROR'], ['errorCode', '500']] } }, thread)
    assert.ok(!JSON.stringify(read).includes(MARKER), thread)
    assert.deepEqual(readEntry(serviceComm(SERVICE_AT, { level: 'ERROR', thread, file: CUSTOM_ERRORS })), { kind: 'payload' }, `${thread}: a payload stays out`)
  }
  // Brackets after a name in an error file's text make it the entry's logger as parseMessage reads it.
  assert.deepEqual(readEntry(mentionsService(SERVICE_AT, true)), { kind: 'service', service: { logger: 'custom.service.example.payment.HEAD', service: 'example.payment', category: 'HEAD', pairs: [] } })
})

test('row 2: a service word where a logger stands, the logger parseMessage reads after it or none: a service’s entry', () => {
  // A service id a dotted name cannot hold: parseMessage reads none, or a name of the body or the text.
  for (const body of [BODIES.json, contextShaped()]) {
    const read = readEntry(serviceHead({ at: SERVICE_AT, service: ODD_SERVICE, body, file: CUSTOM_ERRORS }))
    assert.deepEqual(read, { kind: 'service', service: { logger: `custom.service.${ODD_SERVICE}.HEAD`, service: ODD_SERVICE, category: 'HEAD', pairs: [['status', 'ERROR'], ['errorCode', '500']] } })
    assert.ok(!JSON.stringify(read).includes(MARKER))
  }
  assert.deepEqual(readEntry(serviceLog(SERVICE_AT, { service: ODD_SERVICE, thread: 'job', text: contextShaped() })), { kind: 'service', service: { logger: `custom.service.${ODD_SERVICE}.LOG`, service: ODD_SERVICE, category: 'LOG', pairs: [] } })
  assert.deepEqual(readEntry(oddComm(SERVICE_AT, CUSTOM_ERRORS)), { kind: 'payload' })
})

test('row 3: in a service log, with no service logger where a logger stands: its pairs of the head alone', () => {
  const pairsOnly = (pairs: [string, string][]) => ({ kind: 'service', service: { logger: null, service: null, category: null, pairs } })
  // Another logger before any service word; a service logger named only in a body; no logger at all.
  assert.deepEqual(readEntry(repeatNotice(SERVICE_AT, 'system')), pairsOnly([['status', 'ERROR'], ['errorCode', '500']]))
  assert.deepEqual(readEntry(bodyNamesLogger(SERVICE_AT, 'HEAD')), pairsOnly([['status', 'ERROR'], ['errorCode', '502']]))
  assert.deepEqual(readEntry(bodyNamesLogger(SERVICE_AT, 'COMM', '504')), pairsOnly([['status', 'ERROR'], ['errorCode', '504']]), 'a COMM named in a body drops nothing')
  assert.deepEqual(readEntry(unknownShape(SERVICE_AT)), pairsOnly([['status', 'ERROR'], ['errorCode', '503']]))
  // A service word after a stray word is no logger, even in a service log.
  assert.deepEqual(readEntry({ file: SERVICE_FILE, message: `[worker 7] see custom.service.${MARKER}.HEAD status=ERROR` }), pairsOnly([['status', 'ERROR']]))
})

test('row 4: in any other file, with no service logger: an error of the log, parsed as before', () => {
  for (const entry of [repeatNotice(SERVICE_AT, 'system', ERRORS), bodyNamesLogger(SERVICE_AT, 'HEAD', '502', CUSTOM_ERRORS), bodyNamesLogger(SERVICE_AT, 'COMM', '504', CUSTOM_ERRORS), mentionsService(SERVICE_AT)]) {
    assert.deepEqual(readEntry(entry), { kind: 'error', parsed: parseMessage(entry.message) }, entry.message)
  }
})
