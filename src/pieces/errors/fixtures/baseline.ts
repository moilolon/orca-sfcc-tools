// Every entry of the piece's fixtures, named, for the baseline of signatures.json: the signature
// and the sample the code gave each before phase 13 changed the rules for a service's entries.
// Invented, like the rest of the fixtures.
import { cartError, importError, jobError, LOGS_GET, nullError, paymentError, templateError, type FixtureEntry } from './logs.ts'

const AT = '2026-11-26 10:15:02.123 GMT'
const CUSTOM_FILE = 'customerror-blade0-1-appserver-20261126.log'

/** A custom logger's error with no trace, on a request's thread. */
function noTrace(logger: string, text: string, pipeline = 'Cart-Show'): FixtureEntry {
  const message = `PipelineCallServlet|1|Sites-A-Site|${pipeline}|PipelineCall|s ${logger} ${text}`
  return { file: CUSTOM_FILE, timestamp: AT, level: 'ERROR', message, raw: `[${AT}] ERROR ${message}` }
}

/** Every fixture entry by name. A name says which fixture and which arguments made it. */
export const BASELINE_ENTRIES: readonly (readonly [string, FixtureEntry])[] = [
  ...LOGS_GET.entries.map((entry, index) => [`LOGS_GET[${index}]`, entry] as const),
  ['cartError', cartError({ at: AT })],
  ['cartError other host and locale', cartError({ at: AT, host: 'www.example.fr', locale: 'fr_FR', site: 'Sites-Other-Site' })],
  ['jobError', jobError(AT)],
  ['jobError other file', jobError(AT, 'export_20261201_0700.xml')],
  ['paymentError', paymentError(AT, '00012345', 'jane.doe@example.com', '59.90')],
  ['templateError', templateError({ at: AT })],
  ['templateError other compilation', templateError({ at: AT, site: 'Sites-Other-Site', session: 'Lm4No_8pRs', request: 'Hy6Tg3FrD2SwBAAB_-1-01', number: '-7788990011223344556', hash: '9e8d7c6b5a4f3e2d1c0b' })],
  ['nullError', nullError(AT)],
  ['nullError total', nullError(AT, { property: 'total' })],
  ['nullError Checkout-Begin', nullError(AT, { pipeline: 'Checkout-Begin' })],
  ['importError', importError(AT)],
  ['importError other step', importError(AT, { thread: '9911', ids: ['0f9e8d7c6b', '5a4b3c2d1e'], step: 'ImportExample-Merge(*_other_*)' })],
  // Loggers close to a service's that are not one: `custom.Service` (upper case), `custom.services`.
  ['custom.Service status 404', noTrace('custom.Service', 'call failed with status 404')],
  ['custom.Service HTTP 502', noTrace('custom.Service', 'HTTP/1.1 502 from upstream')],
  ['custom.Service statusCode', noTrace('custom.Service', 'rejected with statusCode=429')],
  ['custom.services errorCode', noTrace('custom.services.Tax', 'status=ERROR errorCode=500 errorMessage=upstream down')],
  ['custom.Db errorCode', noTrace('custom.Db', 'insert failed, errorCode=1400')]
]
