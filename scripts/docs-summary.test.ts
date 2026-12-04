// What the API reference says of each module: its summary from its `//` header, its name and its
// group.
import { assert, test } from 'orca/testing'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { firstSentence, GROUPS, groupOf, headerComment, moduleName, moduleSummary } from './docs-summary'

const SRC = fileURLToPath(new URL('../src', import.meta.url))

test('the header is the opening // block, up to its first empty comment line', () => {
  const text = '// The first line\n// and the second.\n//\n// Another paragraph.\nimport x from "y"\n'
  assert.equal(headerComment(text), 'The first line and the second.')
  assert.equal(headerComment('﻿// With a BOM.\r\n// CRLF.\r\n'), 'With a BOM. CRLF.')
  assert.equal(headerComment('import x from "y"\n// Too late.\n'), null)
  assert.equal(headerComment('/** A JSDoc comment. */\n'), null)
  assert.equal(headerComment('/// <reference types="node" />\n'), null)
})

test('the summary is the first sentence', () => {
  assert.equal(firstSentence('The only module that reads dw.json. It turns each role'), 'The only module that reads dw.json.')
  assert.equal(firstSentence('Texts in English and Spanish.'), 'Texts in English and Spanish.')
  assert.equal(firstSentence('Phase 6.3 and `a. B` stay whole. Then more.'), 'Phase 6.3 and `a. B` stay whole.')
  assert.equal(firstSentence('Several, e.g. More of them, stay. Next.'), 'Several, e.g. More of them, stay.')
  assert.equal(firstSentence('A pop-up (features/hover.ts). app.ts calls it.'), 'A pop-up (features/hover.ts).')
  assert.equal(firstSentence('Its requests and events. src/protocol.ts imports this file.'), 'Its requests and events.')
  assert.equal(firstSentence('Read by src/protocol.ts and the worker. Then more.'), 'Read by src/protocol.ts and the worker.')
  assert.equal(firstSentence('Imported by src/protocol.ts. More.'), 'Imported by src/protocol.ts.')
  assert.equal(firstSentence('one sentence, lower case. then more'), 'one sentence, lower case. then more')
  assert.equal(firstSentence('No end at all'), 'No end at all')
  assert.equal(moduleSummary('// One. Two.\n'), 'One.')
  assert.equal(moduleSummary('export const x = 1\n'), null)
})

test('a module is named by its path in src/, without pieces/', () => {
  assert.equal(moduleName('core/b2c.ts'), 'core/b2c')
  assert.equal(moduleName('pieces/engine/js/lexer.ts'), 'engine/js/lexer')
  assert.equal(moduleName('panel/ui.tsx'), 'panel/ui')
  assert.equal(moduleName('protocol.ts'), 'protocol')
})

test('a module is grouped by its folder', () => {
  assert.equal(groupOf('core/b2c.ts'), 'Core')
  assert.equal(groupOf('pieces/sandbox/ownership.ts'), 'Sandbox')
  assert.equal(groupOf('pieces/engine/worker.ts'), 'Engine')
  assert.equal(groupOf('pieces/engine/js/lexer.ts'), 'Engine: js')
  assert.equal(groupOf('pieces/engine/query/hover.ts'), 'Engine: query')
  assert.equal(groupOf('pieces/editor/surface/view.ts'), 'Editor')
  assert.equal(groupOf('panel/ui.tsx'), 'Panel and worker')
  assert.equal(groupOf('protocol.ts'), 'Panel and worker')
  assert.equal(groupOf('pieces/unknown/x.ts'), null)
  assert.equal(groupOf('elsewhere.ts'), null)
})

test('every module of src/ opens with a header and has a group', () => {
  const walk = (folder: string): string[] =>
    readdirSync(folder).flatMap((name) => {
      const path = join(folder, name)
      return statSync(path).isDirectory() ? (name === 'fixtures' ? [] : walk(path)) : [path]
    })
  const modules = walk(SRC).filter((path) => /\.tsx?$/.test(path) && !/\.(?:test|check)\.tsx?$/.test(path))
  assert.ok(modules.length > 100)
  for (const path of modules) {
    const name = relative(SRC, path).replace(/\\/g, '/')
    assert.ok(moduleSummary(readFileSync(path, 'utf8')), `${name} opens with no // header`)
    const group = groupOf(name)
    assert.ok(group !== null && GROUPS.includes(group), `${name} has no group`)
  }
})
