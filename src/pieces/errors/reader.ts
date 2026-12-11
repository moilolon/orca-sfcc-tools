// What `b2c logs get --json` prints, taken apart. Pure: no Orca or Node imports, so the command
// line of phase 4 can load it outside Orca.
//
// The answer is `{ count, entries: [{ file, timestamp, level, message, raw }] }`. One entry is one
// error with its whole stack trace inside `message`; `raw` is `[timestamp] LEVEL ` and the message
// again, and is never kept. The first line of `message` is the thread, the logger, what the logger
// writes of the request, and the text. The shapes an instance writes:
//
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom.Cart [] text
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom [] text
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid system.core Sites-Example-Site STOREFRONT sessionid requestid 123 - text
//   CustomJobThread|5678|Export Orders - Daily|ExportOrders-Send|9 system.core Sites-Site JOB 1a2b3c 4d5e6f 123 - text
//   http-nio-8080-exec-7 com.example.Service - - - - 123 - text
//
//   - The thread: pipe-separated fields (thread, thread id, site, pipeline or controller, call
//     type, session); a job's (thread, thread id, the job's name, which may hold spaces, its
//     step, and at times a number); or a plain thread name.
//   - The logger: a dotted name, or `custom` alone before its brackets. A compiled template's
//     (`org.apache.jsp.…_jsp`) is read back into the template's own name (`templateLogger`).
//   - A custom logger writes `[]` before its text; it is dropped.
//   - A system logger writes the request's context before its text (`CONTEXT`): the site, the kind
//     of request, the session, the request and a number, each `-` when there is none, then ` - `.
//     It is dropped too: the session and the request differ on every request, so a text that kept
//     them would make every occurrence an error of its own.
//
// The lines after the first are the rest of the entry: system and request information, and the
// stack trace, one `at …` line per frame. `timestamp` is `YYYY-MM-DD HH:mm:ss.SSS GMT`, not ISO
// 8601, and entries do not come in order: they are parsed and sorted here.
//
// The service framework's entries (the `service-<prefix>-…-<date>.log` files, spike S14) are a
// custom logger's, `custom.service.<service id>.<CATEGORY>`, on any of the threads above:
//
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom.service.example.payment.HEAD [] service=example.payment status=ERROR errorCode=500 errorMessage=<the response body>
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom.service.example.payment.HEAD [] service=example.payment status=OK
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom.service.example.payment.COMM [] <a request, a response or a call's URL>
//   PipelineCallServlet|1234|Sites-Example-Site|Cart-Show|PipelineCall|sessionid custom.service.example.payment.LOG [] <the project's own text>
//
//   - `HEAD` says how a call ended: an error is told by its level, and after `errorMessage=` comes
//     the failed call's whole response body, of any shape and on several lines.
//   - `COMM` holds a call's payload (bodies, a URL with its query), mostly at INFO.
//   - `LOG` is what the project's code writes through the service's logger.
//
// Of a service entry only tokens are read (`readEntry`): its service id and category, from the
// logger, and the `status`, `errorCode` and `unavailableReason` pairs of its first line before the
// first `errorMessage=`. Its free text, its later lines and its thread are never handed on, so
// nothing of a call's payload reaches a signature, a sample or `seen.json`; a `COMM` entry is
// left out whole.

/**
 * One entry of the log, without its `raw` text. `timestamp` is milliseconds since the epoch;
 * `bytes` is the size of the entry in its file (of `raw`, else of the message), to tell whether
 * b2c's window on a file was full.
 */
export type LogEntry = { file: string; timestamp: number; level: string; message: string; bytes: number }

/** The levels that are errors: anything else read from a file is not one. */
export const ERROR_LEVELS: readonly string[] = ['ERROR', 'FATAL']

/** UTF-8 size of a text, without Node. */
function utf8Bytes(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

/**
 * A frame of a stack trace. `file` is the script's path on the instance
 * (`app_example/cartridge/scripts/cart.js`) or a Java file (`Engine.java`); `script` says which.
 */
export type Frame = { file: string; function: string | null; line: number | null; script: boolean }

export type ParsedMessage = {
  /** The pipe-separated fields of the thread, the session included; a plain thread name is one field. */
  fields: string[]
  /** The site (`Sites-Example-Site`) the thread or the logger's context names, or null. */
  site: string | null
  /** The pipeline or controller (`Cart-Show`), or a job and its step (`Export Orders / Send`), or null. */
  pipeline: string | null
  /** The logger (`custom.Cart`, `custom`, `system.core`), or null when the line names none. */
  logger: string | null
  /** The rest of the first line: the error's own text, without the logger's brackets or context. */
  text: string
  /** The lines after the first. */
  trace: string[]
  /** The frames of the trace, top first. */
  frames: Frame[]
}

/** The levels a log line can carry, as b2c and the instance write them. */
const LEVELS = /^(?:FATAL|ERROR|WARN|WARNING|INFO|DEBUG|TRACE)\b\s*/

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3})\d*)?\s*(?:GMT|UTC|Z)?$/

/** `2026-11-26 00:10:02.123 GMT` as milliseconds since the epoch, or null when it is not that. */
export function parseTimestamp(text: unknown): number | null {
  if (typeof text !== 'string') return null
  const match = TIMESTAMP.exec(text.trim())
  if (!match) return null
  const [, year, month, day, hour, minute, second, millis = '0'] = match
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Number(millis.padEnd(3, '0')))
  // Date.UTC rolls an impossible date over (the 31st of November is the 1st of December).
  const date = new Date(ms)
  if (Number.isNaN(ms) || date.getUTCDate() !== Number(day) || date.getUTCMonth() !== Number(month) - 1) return null
  return ms
}

/**
 * The entries of a `logs get --json` answer, oldest first. An entry without a message or a
 * timestamp that parses is left out, and so is one whose level is not in `levels` when given
 * (any letter case); `raw` is never kept.
 */
export function parseLogEntries(json: unknown, { levels }: { levels?: readonly string[] } = {}): LogEntry[] {
  const entries = json && typeof json === 'object' && Array.isArray((json as { entries?: unknown }).entries) ? (json as { entries: unknown[] }).entries : []
  const parsed: LogEntry[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const { file, timestamp, level, message, raw } = entry as Record<string, unknown>
    const at = parseTimestamp(timestamp)
    if (at === null || typeof message !== 'string') continue
    const levelText = typeof level === 'string' ? level : ''
    if (levels && !levels.includes(levelText.toUpperCase())) continue
    const bytes = utf8Bytes(typeof raw === 'string' ? raw : message)
    parsed.push({ file: typeof file === 'string' ? file : '', timestamp: at, level: levelText, message, bytes })
  }
  // Stable: two entries of the same millisecond keep the order b2c gave them.
  return parsed.map((entry, index) => ({ entry, index })).sort((a, b) => a.entry.timestamp - b.entry.timestamp || a.index - b.index).map(({ entry }) => entry)
}

/** A dotted name (`custom.Cart`, `system.core`, `com.example.Engine`). */
const DOTTED = String.raw`[A-Za-z_$][\w$-]*(?:\.[\w$-]+)+`
/** A logger: a dotted name. `custom` alone is one only before its brackets. */
const LOGGER = new RegExp(`^${DOTTED}$`)

/** Pipe-separated fields with no space in them, then the session, then the rest. */
const FIELDS = /^((?:[^|\s]*\|)+)(\S*)(?:\s+([\s\S]*))?$/

/**
 * What a system logger writes between its name and its text: an optional code of the platform
 * (`ISH-CORE-2368`, kept as the start of the text), the site (`Sites-Example-Site`, or
 * `Sites-Site` for the organisation), the kind of request (`STOREFRONT`, `JOB`, `BUSINESSMGR`),
 * the session, the request and a number, each `-` when there is none, then ` - `.
 */
const CONTEXT_SHAPE = String.raw`(?:([A-Z]+(?:-[A-Z]+)*-\d+)\s+)?(Sites-[\w-]*Site|-)\s+(?:[A-Z][A-Z_]*|-)\s+\S+\s+\S+\s+(?:-?\d+|-)\s+-(?=\s|$)`
const CONTEXT = new RegExp(String.raw`^${CONTEXT_SHAPE}\s*`)

/**
 * Where the logger stands in a line, whatever its thread is made of (a job's name holds spaces):
 * a dotted name right before a context, or `custom`, with or without a category, right before its
 * brackets.
 */
const LOGGER_BEFORE_CONTEXT = new RegExp(String.raw`(?:^|\s)(${DOTTED})\s+${CONTEXT_SHAPE}`)
const CUSTOM_LOGGER = /(?:^|\s)(custom(?:\.[\w$-]+)*)\s+\[[^\]\n]*\]/

/** Whether a text starts with a logger: a dotted name, or `custom` before its brackets. */
function startsWithLogger(text: string): boolean {
  const [word = ''] = text.split(/\s+/)
  return LOGGER.test(word) || /^custom\s+\[/.test(text)
}

/** The offset of the logger those two shapes find, the first of them; -1 when neither is there. */
function loggerOffset(line: string): number {
  const offsets = [LOGGER_BEFORE_CONTEXT, CUSTOM_LOGGER].flatMap((pattern) => {
    const match = pattern.exec(line)
    return match ? [match.index + match[0].indexOf(match[1])] : []
  })
  return offsets.length > 0 ? Math.min(...offsets) : -1
}

/** A site as a thread's field or a context writes it; `Sites-Site` is the organisation's. */
const SITE = /^Sites-(?:.+-)?Site$/

/**
 * A compiled template's logger, read back. Java writes it as `org.apache.jsp.…_jsp`, each
 * character a name cannot hold as `_` and four hexadecimal digits (`_005f` for `_`, `_002d` for
 * `-`), with `-<n>-<hash>` before its `_jsp`. The hash goes, since it is the compiled copy's and
 * not the template's, and the characters come back.
 */
function templateLogger(logger: string): string {
  if (!logger.startsWith('org.apache.jsp.')) return logger
  return logger.replace(/_002d\d+_002d[0-9a-f]{6,}(?=_jsp$)/, '').replace(/_([0-9a-f]{4})/g, (escape, hex: string) => {
    const code = parseInt(hex, 16)
    return code > 0x20 && code < 0x7f ? String.fromCharCode(code) : escape
  })
}

/**
 * The pipeline or controller: the field after the site. A job's thread names no site: it is
 * `CustomJobThread` or `SystemJobThread`, its number, the job and its step, and those two stand
 * in (`Export Orders - Daily / ExportOrders-Send`).
 */
function pipelineOf(fields: readonly string[]): string | null {
  const siteIndex = fields.findIndex((field) => SITE.test(field))
  if (siteIndex !== -1) return fields[siteIndex + 1] || null
  if (!/JobThread$/.test(fields[0] ?? '') || !/^\d+$/.test(fields[1] ?? '')) return null
  const [job = '', step = ''] = fields.slice(2).map((field) => field.trim())
  return job ? (step ? `${job} / ${step}` : job) : null
}

/** A script frame: `at app_x/cartridge/scripts/a.js:12 (name)`, the line and the name optional. */
const SCRIPT_FRAME = /^\s*at\s+(\S+?\.(?:js|ds|isml))(?:[:#](\d+))?(?::\d+)?(?:\s*\(([^()]*)\))?\s*$/
/** A Java frame: `at com.example.Engine.run(Engine.java:42)`. */
const JAVA_FRAME = /^\s*at\s+([\w$.<>]+)\(([^():]+?)(?::(\d+))?\)\s*$/

/** One line of a trace as a frame, or null when it is not one. */
export function parseFrame(line: string): Frame | null {
  const script = SCRIPT_FRAME.exec(line)
  if (script) {
    const [, file, lineNumber, name] = script
    return { file: file.replace(/^\/+/, ''), function: name?.trim() || null, line: lineNumber ? Number(lineNumber) : null, script: true }
  }
  const java = JAVA_FRAME.exec(line)
  if (java) {
    const [, name, file, lineNumber] = java
    return { file, function: name, line: lineNumber ? Number(lineNumber) : null, script: false }
  }
  return null
}

/** The message of an entry taken apart: its fields, its logger and text, and its trace. */
export function parseMessage(message: string): ParsedMessage {
  const [first = '', ...trace] = message.replace(/\r\n?/g, '\n').split('\n')
  const line = first.trim()
  let fields: string[] = []
  let rest = line
  // The thread: plain pipe fields when the logger follows them; else what stands before the
  // logger, where one is found (a job's name holds spaces, a plain thread name no pipe).
  const match = FIELDS.exec(line)
  const offset = match && startsWithLogger((match[3] ?? '').trim()) ? -1 : loggerOffset(line)
  if (offset !== -1) {
    const thread = line.slice(0, offset).trim()
    fields = thread ? thread.split('|') : []
    rest = line.slice(offset)
  } else if (match) {
    fields = [...match[1].split('|').slice(0, -1), match[2]]
    rest = match[3] ?? ''
  }
  rest = rest.trim()
  let logger: string | null = null
  const [word = ''] = rest.split(/\s+/)
  const custom = word === 'custom' || word.startsWith('custom.')
  if (startsWithLogger(rest)) {
    logger = templateLogger(word)
    rest = rest.slice(word.length).trim()
  }
  // A custom logger's empty brackets, or a system logger's context: neither is the error's text.
  if (logger !== null && custom) rest = rest.replace(/^\[\]\s*/, '')
  const context = logger !== null && !custom ? CONTEXT.exec(rest) : null
  if (context) rest = `${context[1] ? `${context[1]} ` : ''}${rest.slice(context[0].length)}`
  const text = rest.trim().replace(LEVELS, '').replace(/^[-:]\s+/, '').trim()
  const named = context && context[2] !== '-' ? context[2] : null
  const site = fields.find((field) => SITE.test(field)) ?? named
  const pipeline = pipelineOf(fields)
  const frames = trace.map(parseFrame).filter((frame): frame is Frame => frame !== null)
  return { fields, site, pipeline, logger, text, trace, frames }
}

/**
 * The `--filter` prefixes of the setting (`['error', 'customerror']`, or a text of them separated by
 * commas); only plain prefixes are kept (a letter or digit first, so none reads as a flag). None:
 * `error` and `customerror`.
 */
export function filtersOf(setting: unknown): string[] {
  const words = Array.isArray(setting) ? setting.filter((word): word is string => typeof word === 'string') : typeof setting === 'string' ? setting.split(/[\s,]+/) : []
  const kept = words.filter((word) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(word))
  return kept.length > 0 ? [...new Set(kept)] : ['error', 'customerror']
}

/** The logger every service entry is written under: `custom.service.<service id>.<CATEGORY>`. */
export const SERVICE_LOGGER_PREFIX = 'custom.service.'
/** The category of a service entry that holds a call's payload: left out of a read whole. */
export const PAYLOAD_CATEGORY = 'COMM'
/** The file prefix of the service framework's logs, as `--filter` and the setting name it. */
export const SERVICE_FILE_PREFIX = 'service-'
/** The pairs of a service entry that are read, in the order a sample writes them. */
export const SERVICE_PAIR_KEYS: readonly string[] = ['status', 'errorCode', 'unavailableReason']
/** Where a failed call's response body starts: nothing from here on is read. */
const BODY_MARK = 'errorMessage='
/** A value that is a token, the only kind a pair keeps. */
const TOKEN = /^[A-Za-z0-9._-]{1,64}$/

/**
 * What is read of a service entry: tokens only. `logger` is the service's logger as the entry
 * names it (null when it names none: an entry of a `service-` file under another logger or none),
 * `service` and `category` what it is made of, `pairs` the pairs found that are tokens, in the
 * order of `SERVICE_PAIR_KEYS`.
 */
export type ServiceEntry = { logger: string | null; service: string | null; category: string | null; pairs: [string, string][] }

/**
 * One entry as a read takes it: an error of the log (`parsed`), a service entry with only its
 * tokens, or one left out (a service call's payload, `COMM`).
 */
export type ReadEntry = { kind: 'error'; parsed: ParsedMessage } | { kind: 'service'; service: ServiceEntry } | { kind: 'payload' }

/** Whether a file is one of the service framework's logs: its name starts with `service-`. */
export function isServiceFile(file: string): boolean {
  return (file.split(/[\\/]/).pop() ?? '').startsWith(SERVICE_FILE_PREFIX)
}

/**
 * Where parseMessage finds the logger of a first line (trimmed), or -1 when it finds none: right
 * after plain pipe fields when one stands there, else the first of loggerOffset's shapes, else at
 * the start of a line with no pipe fields. The same steps as parseMessage's, written apart so that
 * parseMessage itself is not touched.
 */
function loggerStart(line: string): number {
  const match = FIELDS.exec(line)
  if (match && startsWithLogger((match[3] ?? '').trim())) return line.length - (match[3] ?? '').length
  const offset = loggerOffset(line)
  if (offset !== -1) return offset
  return !match && startsWithLogger(line) ? 0 : -1
}

/** A job's thread: `…JobThread`, its number, the job's name (which may hold spaces), then fields with none. */
const JOB_THREAD = /^\S*JobThread\|\d+\|[^|]*(?:\|[^|\s]*)+$/

/**
 * Row 2 of readEntry's table, the search for a service's logger parseMessage did not read as the
 * logger: the first `custom.service.` word of the head of a first line (what comes before its
 * first `errorMessage=`), when what stands before it is a thread (nothing, one word: pipe fields
 * and their session or a plain thread name, or a job's thread) and no logger parseMessage finds
 * stands before it. With the text after it in the head. A name further on in a sentence, or
 * anywhere in a failed call's body, is never one.
 */
function serviceLoggerIn(head: string, parsedAt: number): { logger: string; text: string } | null {
  const match = /(?:^|[\s|])(custom\.service\.\S+)/.exec(head)
  if (!match) return null
  const at = match.index + match[0].length - match[1].length
  if (parsedAt !== -1 && parsedAt < at) return null
  const thread = head.slice(0, at).trim()
  if (thread !== '' && /\s/.test(thread) && !JOB_THREAD.test(thread)) return null
  return { logger: match[1], text: head.slice(at + match[1].length) }
}

/**
 * The service id and the category of a service's logger: the category is what follows the last
 * dot when it is upper-case ASCII letters, the id what stands before it; else the whole rest is
 * the id and there is no category.
 */
export function serviceParts(logger: string): { service: string; category: string | null } {
  const rest = logger.slice(SERVICE_LOGGER_PREFIX.length)
  const match = /^(.+)\.([A-Z]+)$/.exec(rest)
  return match ? { service: match[1], category: match[2] } : { service: rest, category: null }
}

/**
 * The pairs of a first line's text: the values of `SERVICE_PAIR_KEYS` before the first
 * `errorMessage=`, each kept only when it is a token, the first of each key.
 */
export function servicePairs(text: string): [string, string][] {
  const head = text.includes(BODY_MARK) ? text.slice(0, text.indexOf(BODY_MARK)) : text
  const found = new Map<string, string>()
  for (const [, key, value] of head.matchAll(/(?<![A-Za-z0-9_])(status|errorCode|unavailableReason)=([^\s,;]*)/g)) {
    if (!found.has(key)) found.set(key, value)
  }
  return SERVICE_PAIR_KEYS.flatMap((key) => {
    const value = found.get(key)
    return value !== undefined && TOKEN.test(value) ? [[key, value] as [string, string]] : []
  })
}

/**
 * One entry as a read takes it. A service entry is one whose logger is `custom.service.<rest>`,
 * whatever its file, or any entry of a `service-` file, whatever logger was found for it or none.
 * Of it only a `ServiceEntry` is handed on, read from the head of its first line, what comes
 * before the first `errorMessage=`: never the body after it, nor the entry's later lines (which a
 * body of several lines spills into), nor its thread. One of category `COMM` is left out.
 *
 * The decision, one row per case, first that holds (`line` the first line, `head` its part
 * before the first `errorMessage=`, "the logger" the one parseMessage reads):
 *
 *   | case                                                   | the entry          | its logger, its pairs            |
 *   |--------------------------------------------------------|--------------------|----------------------------------|
 *   | 1. the logger is a service's and stands in the head,   | a service's        | that logger; the pairs of the    |
 *   |    whatever stands before it (any thread)              | (COMM: left out)   | head after it                    |
 *   | 2. else, a `custom.service.` word stands in the head   | a service's        | that word; the pairs of the head |
 *   |    where a logger stands (after nothing, one word or a | (COMM: left out)   | after it                         |
 *   |    job's thread) and the logger, if any, stands after  |                    |                                  |
 *   |    it (in a body, a LOG line's text, or none: a        |                    |                                  |
 *   |    service id a dotted name cannot hold)               |                    |                                  |
 *   | 3. else, in a `service-` file (another logger before   | a service's        | none; the pairs of the head      |
 *   |    any service word, a service logger named only in a  |                    |                                  |
 *   |    body or a sentence, or none at all)                 |                    |                                  |
 *   | 4. else, in any other file                             | an error of the    | parsed as before, to the byte    |
 *   |                                                        | log                |                                  |
 *
 * A body that names a logger stands after `errorMessage=`: neither row 1 nor row 2 reads it. Row
 * 4 keeps what an error of the log kept before phase 13, even a logger parseMessage read from a
 * body there (an error file's entry with no logger of its own): no such entry changes signature.
 */
export function readEntry(entry: Pick<LogEntry, 'file' | 'message'>): ReadEntry {
  const parsed = parseMessage(entry.message)
  const line = (entry.message.replace(/\r\n?/g, '\n').split('\n')[0] ?? '').trim()
  const head = line.includes(BODY_MARK) ? line.slice(0, line.indexOf(BODY_MARK)) : line
  const at = loggerStart(line)
  const ownIsService = parsed.logger !== null && parsed.logger.startsWith(SERVICE_LOGGER_PREFIX) && at !== -1 && at + parsed.logger.length <= head.length
  const found = ownIsService ? { logger: parsed.logger as string, text: head.slice(at + (parsed.logger as string).length) } : serviceLoggerIn(head, at)
  if (found === null && !isServiceFile(entry.file)) return { kind: 'error', parsed }
  if (found === null) return { kind: 'service', service: { logger: null, service: null, category: null, pairs: servicePairs(head) } }
  const { service, category } = serviceParts(found.logger)
  if (category === PAYLOAD_CATEGORY) return { kind: 'payload' }
  return { kind: 'service', service: { logger: found.logger, service, category, pairs: servicePairs(found.text) } }
}
