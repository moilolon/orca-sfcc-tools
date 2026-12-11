// Invented entries of the service framework's logs, in the shapes spike S14 found (the `HEAD` error
// and its OK line, the `COMM` lines, the `LOG` lines) and a few it did not see (a `HEAD` error on a
// job's thread, the repeated-message notice, a logger the reader cannot find). Every service, site,
// session, host and body below is made up, hosts under example.com. `MARKER` stands in for a
// call's payload: written after `errorMessage=` or in a `LOG` line's text, it must reach no
// sample and nothing in `seen.json`.
import type { FixtureEntry } from './logs.ts'

/** What stands for a call's payload in every body and free text below. */
export const MARKER = 'Zq81PayloadMarker'

/** A service framework's log file, as b2c names it: one per prefix per day. */
export const SERVICE_FILE = 'service-example-blade0-1-appserver-20261126.log'
const CUSTOM_FILE = 'customerror-blade0-1-appserver-20261126.log'

/** The threads a service is called on: a request's (its controller named), a plain one, one whose name holds a space, a job's. */
export type ServiceThread = 'request' | 'plain' | 'spaced' | 'job'

function threadOf(thread: ServiceThread, controller: string): string {
  if (thread === 'plain') return 'http-nio-8080-exec-7'
  if (thread === 'spaced') return 'worker pool-3'
  if (thread === 'job') return 'CustomJobThread|5678|Export Orders - Daily|ExportOrders-Send|9'
  return `PipelineCallServlet|1186012345|Sites-Example-Site|${controller}|PipelineCall|k3Jd8sLq0aZx2Vb7Nn4Mc1Pq`
}

function entry(file: string, timestamp: string, level: string, message: string): FixtureEntry {
  return { file, timestamp, level, message, raw: `[${timestamp}] ${level} ${message}` }
}

/** The bodies a failed call answers with, each holding `MARKER`. */
export const BODIES = {
  json: `{"error":{"code":"card_declined","message":"${MARKER} for jane.doe@example.com","request":"https://api.example.com/v1/pay?token=abc"}}`,
  html: `<html><head><title>502 Bad Gateway</title></head><body><h1>${MARKER}</h1><p>upstream.example.com</p></body></html>`,
  xml: `<?xml version="1.0"?><fault><faultcode>soap:Server</faultcode><faultstring>${MARKER} status=FAKE errorCode=999</faultstring></fault>`,
  plain: `Service temporarily down, ${MARKER} asked to retry later`,
  // A body of several lines, one of them shaped like a script frame.
  lines: `{"error":"${MARKER}",\n\tat app_example/cartridge/scripts/services/payment.js:42 (call)\n"trace":"status=ERROR errorCode=777"}`,
  // A body with spaces and `=` in it, pairs of its own included.
  spaces: `reason = ${MARKER} status=FAKE unavailableReason=FAKE errorCode=123 a=b c = d`
} as const

export type HeadOptions = {
  at: string
  service?: string
  thread?: ServiceThread
  controller?: string
  status?: string
  errorCode?: string | null
  unavailableReason?: string | null
  body?: string
  level?: string
  file?: string
  /** The logger, when it is not `custom.service.<service>.HEAD`. */
  logger?: string
}

/** A `HEAD` line: how a call ended. At ERROR, the pairs then the failed call's body after `errorMessage=`. */
export function serviceHead(options: HeadOptions): FixtureEntry {
  const { at, service = 'example.payment', thread = 'request', controller = 'CheckoutServices-PlaceOrder', status = 'ERROR', errorCode = '500', unavailableReason = null, body = BODIES.json, level = 'ERROR', file = SERVICE_FILE } = options
  const logger = options.logger ?? `custom.service.${service}.HEAD`
  const pairs = [`service=${service}`, `status=${status}`, errorCode === null ? '' : `errorCode=${errorCode}`, unavailableReason === null ? '' : `unavailableReason=${unavailableReason}`].filter(Boolean).join(' ')
  const tail = status === 'OK' ? '' : ` errorMessage=${body}`
  return entry(file, at, level, `${threadOf(thread, controller)} ${logger} [] ${pairs}${tail}`)
}

/** A `COMM` line: a request, a response or a call's URL, its payload whole. */
export function serviceComm(at: string, { level = 'INFO', thread = 'request' as ServiceThread, service = 'example.payment', file = SERVICE_FILE } = {}): FixtureEntry {
  const text = `Request: POST https://api.example.com/v1/pay?card=4111111111111111 {"amount":"59.90","note":"${MARKER}"}`
  return entry(file, at, level, `${threadOf(thread, 'CheckoutServices-PlaceOrder')} custom.service.${service}.COMM [] ${text}`)
}

/** A `LOG` line: what the project's code writes through the service's logger, its own words. */
export function serviceLog(at: string, { level = 'ERROR', thread = 'request' as ServiceThread, service = 'example.payment', text = `Payment for jane.doe@example.com failed: ${MARKER}` } = {}): FixtureEntry {
  return entry(SERVICE_FILE, at, level, `${threadOf(thread, 'CheckoutServices-PlaceOrder')} custom.service.${service}.LOG [] ${text}`)
}

/** The platform's notice that a message repeated, quoting a `HEAD` error: under the service's logger, or a system logger's. */
export function repeatNotice(at: string, under: 'service' | 'system', file = SERVICE_FILE): FixtureEntry {
  const quoted = `service=example.payment status=ERROR errorCode=500 errorMessage=${BODIES.json}`
  const message =
    under === 'service'
      ? `${threadOf('request', 'Cart-Show')} custom.service.example.payment.HEAD [] The following message was generated more than 10 times within the last 180 seconds. Message: ${quoted}`
      : `${threadOf('request', 'Cart-Show')} system.core Sites-Example-Site STOREFRONT k3Jd8sLq0aZx2Vb7Nn4Mc1Pq Zx8Kq2LmN4PrBAAB_-0-00 4411223344556677889 - The following message was generated more than 10 times within the last 180 seconds: custom.service.example.payment.HEAD ${quoted}`
  return entry(file, at, 'ERROR', message)
}

/** An entry of a service log whose logger the reader cannot find: a thread it does not know, then the text. */
export function unknownShape(at: string): FixtureEntry {
  return entry(SERVICE_FILE, at, 'ERROR', `[worker 7] something odd ${MARKER} status=ERROR errorCode=503 errorMessage=${BODIES.plain}`)
}

/** A service's `HEAD` error written to a custom error file, not a service log: still a service's entry. */
export function headInCustomError(at: string): FixtureEntry {
  return serviceHead({ at, file: CUSTOM_FILE })
}

/** A service id that is no token: a dotted name cannot hold its characters, so the generic reading finds no logger in it. */
export const ODD_SERVICE = 'example.zahlung-ü:v2'

/**
 * Free text shaped like a system logger and its context (a dotted name, then `- - - - 1 -`): read
 * on its own, the generic reading would take that name for the logger and what follows for the text.
 */
export function contextShaped(tail = ''): string {
  return `gateway said: com.example.Gw - - - - 1 - ${MARKER} failed${tail}`
}

/** A `COMM` line of a service whose id is no token, its payload shaped like a logger's context. */
export function oddComm(at: string, file = SERVICE_FILE): FixtureEntry {
  return entry(file, at, 'ERROR', `${threadOf('request', 'Cart-Show')} custom.service.${ODD_SERVICE}.COMM [] Response: ${contextShaped()}`)
}

/** An entry on a thread the reader does not know, whose body names a service's logger (a service log's by default). */
export function bodyNamesLogger(at: string, category: 'HEAD' | 'COMM', errorCode = '502', file = SERVICE_FILE): FixtureEntry {
  return entry(file, at, 'ERROR', `[worker 7] call failed status=ERROR errorCode=${errorCode} errorMessage=see custom.service.${MARKER}.${category} [] for details`)
}

/**
 * An error file's entry on a thread the reader does not know whose text names a service's logger:
 * with no brackets after it parseMessage reads no logger, and it is an error of the log as it
 * always was; with them, parseMessage reads that name as its logger, and it is a service's entry.
 */
export function mentionsService(at: string, brackets = false): FixtureEntry {
  const text = `[worker 7] lookup of custom.service.example.payment.HEAD${brackets ? ' []' : ''} failed after retry`
  return entry('error-blade0-1-appserver-20261126.log', at, 'ERROR', text)
}
