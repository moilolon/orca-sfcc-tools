// Go to line: what the bar's field reads, `line` or `line:column` (or `line,column`), both counted
// from 1 as the gutter and a stack trace count them. A line past the end goes to the last line, a
// column past a line's end to its end; zero, a negative number or anything else is no line. Pure.

/** The place a text names, 1-based and within the file; null when it names none. */
export function parseGoto(text: string, lineCount: number): { line: number; column: number } | null {
  const match = /^\s*(\d{1,9})\s*(?:[:,]\s*(\d{1,9})\s*)?$/.exec(text)
  if (!match) return null
  const line = Number(match[1])
  const column = match[2] === undefined ? 1 : Number(match[2])
  if (line < 1 || column < 1) return null
  return { line: Math.min(line, Math.max(1, lineCount)), column }
}
