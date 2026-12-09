// XML one line at a time (site archives, metadata, `.project`): tags, attributes, quoted values,
// comments, CDATA, processing instructions and declarations, and entities in text. The state is
// one word: `x` text, `t` inside a tag, `q"`/`q'` a quoted value in a tag, `c` a comment, `d` a
// CDATA section, `p` and `!` a processing instruction or a declaration with no name. Coloured as
// Orca's editor does (Monaco's XML grammar): a CDATA section and the text plain, a value with its
// quotes apart from a script's string, the `<`, `</`, `>`, `/>`'s `>` and `?>` of a tag as XML's
// delimiters and its `=` plain. `<?xml …?>` and `<!DOCTYPE …>` are read as tags: `<?` or `<!` a
// delimiter, the name a metatag, then attributes and values as in any tag.
import { C, push, XML_DELIM, type LineLexer, type LineTokens } from './tokens'

const NAME = /[A-Za-z_:][\w:.-]*/y
const ENTITY = /&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z]\w*);/y

export function lexXmlLine(text: string, state: string): { tokens: LineTokens; state: string } {
  const out: LineTokens = []
  const n = text.length
  let mode = state || 'x'
  let i = 0
  const until = (word: string, cls: number, next: string) => {
    const at = text.indexOf(word, i)
    if (at === -1) {
      push(out, i, n, cls)
      i = n
      return
    }
    push(out, i, at + word.length, cls)
    i = at + word.length
    mode = next
  }
  for (let guard = 0; i < n && guard <= n * 2 + 4; guard++) {
    if (mode === 'c') until('-->', C.comment, 'x')
    else if (mode === 'd') until(']]>', C.plain, 'x')
    else if (mode === 'p') until('?>', C.meta, 'x')
    else if (mode === '!') until('>', C.meta, 'x')
    else if (mode[0] === 'q') {
      const quote = mode[1]
      const at = text.indexOf(quote, i)
      if (at === -1) {
        push(out, i, n, C.value)
        i = n
      } else {
        push(out, i, at + 1, C.value)
        i = at + 1
        mode = 't'
      }
    } else if (mode === 't') {
      const c = text[i]
      if (c === ' ' || c === '\t') i++
      else if (c === '>' || (c === '/' && text[i + 1] === '>') || (c === '?' && text[i + 1] === '>')) {
        // Monaco colours the `/` of `/>` as the tag's name.
        if (c === '/') push(out, i, i + 1, C.tag)
        else if (c === '?') push(out, i, i + 1, XML_DELIM)
        const width = c === '>' ? 1 : 2
        push(out, i + width - 1, i + width, XML_DELIM)
        i += width
        mode = 'x'
      } else if (c === '=') {
        // Monaco gives the `=` of an attribute no colour of its own.
        push(out, i, i + 1, C.plain)
        i++
      } else if (c === '"' || c === "'") {
        push(out, i, i + 1, C.value)
        i++
        mode = 'q' + c
      } else {
        NAME.lastIndex = i
        const match = NAME.exec(text)
        const end = match ? i + match[0].length : i + 1
        push(out, i, end, match ? C.attr : C.plain)
        i = end
      }
    } else {
      // Text: up to a tag or an entity.
      let p = i
      while (p < n && text[p] !== '<' && text[p] !== '&') p++
      push(out, i, p, C.plain)
      i = p
      if (i >= n) break
      if (text[i] === '&') {
        ENTITY.lastIndex = i
        const match = ENTITY.exec(text)
        const end = match ? i + match[0].length : i + 1
        push(out, i, end, match ? C.escape : C.plain)
        i = end
        continue
      }
      if (text.startsWith('<!--', i)) {
        mode = 'c'
        push(out, i, i + 4, C.comment)
        i += 4
        continue
      }
      if (text.startsWith('<![CDATA[', i)) {
        push(out, i, i + 9, C.plain)
        i += 9
        mode = 'd'
        continue
      }
      if (text[i + 1] === '?' || text[i + 1] === '!') {
        // `<?name` and `<!name`: a delimiter, a metatag, then the rest as a tag's attributes.
        NAME.lastIndex = i + 2
        const named = NAME.exec(text)
        if (named) {
          push(out, i, i + 2, XML_DELIM)
          push(out, i + 2, i + 2 + named[0].length, C.meta)
          i += 2 + named[0].length
          mode = 't'
        } else mode = text[i + 1] === '?' ? 'p' : '!'
        continue
      }
      const end = text[i + 1] === '/' ? i + 2 : i + 1
      NAME.lastIndex = end
      const match = NAME.exec(text)
      if (!match) {
        push(out, i, i + 1, C.plain)
        i++
        continue
      }
      push(out, i, end, XML_DELIM)
      push(out, end, end + match[0].length, C.tag)
      i = end + match[0].length
      mode = 't'
    }
  }
  return { tokens: out, state: mode }
}

export const xml: LineLexer = {
  initial: 'x',
  line: lexXmlLine
}
