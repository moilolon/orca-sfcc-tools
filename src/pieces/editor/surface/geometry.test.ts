// Where a column is drawn: a long line's checkpoints give the same x as walking it whole (tabs and
// characters past ASCII included), the column under an x is the nearest one, and a column at the end
// of a 600 KB line costs at most a checkpoint's characters once the line was measured.
import { assert, test } from 'orca/testing'
import { LineGeometry, LONG_LINE, STEP } from './geometry'
import { TAB_SIZE } from './model'

const CHAR = 8
/** Each character past ASCII measured as one and a half widths, as a proportional fallback would. */
const measure = (text: string) => {
  let w = 0
  for (const c of text) w += c.charCodeAt(0) > 127 ? CHAR * 1.5 : CHAR
  return w
}

/** The x of a column walking the whole prefix: what the view did before the checkpoints. */
function reference(text: string, col: number): number {
  let out = ''
  for (const c of text.slice(0, col)) out += c === '\t' ? ' '.repeat(TAB_SIZE - (out.length % TAB_SIZE)) : c
  return measure(out)
}

test('a long line measured by checkpoints gives the x of the whole walk', () => {
  const geometry = new LineGeometry(() => CHAR, measure)
  const text = 'a\tbé c\t\tdéf ghij '.repeat(400)
  assert.ok(text.length > LONG_LINE)
  for (const col of [0, 1, 2, 5, STEP - 1, STEP, STEP + 1, 1000, 3333, text.length - 1, text.length]) {
    assert.equal(geometry.x(0, text, col), reference(text, col), `column ${col}`)
  }
  const ascii = 'x\ty  z'.repeat(500)
  for (const col of [0, 3, STEP, 1001, ascii.length]) assert.equal(geometry.x(1, ascii, col), reference(ascii, col), `ascii column ${col}`)
})

test('the column under an x is the nearest, on short and long lines alike', () => {
  const geometry = new LineGeometry(() => CHAR, measure)
  for (const text of ['short\tline', 'abc '.repeat(1000)]) {
    for (const col of [0, 1, 7, text.length >> 1, text.length]) {
      const x = geometry.x(0, text, col)
      assert.equal(geometry.colAt(0, text, x), col, `x of column ${col}`)
      assert.equal(geometry.colAt(0, text, x + CHAR * 0.4), col, `just after column ${col}`)
    }
    assert.equal(geometry.colAt(0, text, -5), 0)
    assert.equal(geometry.colAt(0, text, 1e9), text.length)
  }
})

test('a column at the end of a 600 KB line costs a checkpoint, not the line', () => {
  const geometry = new LineGeometry(() => CHAR, measure)
  const text = 'var a = 1; '.repeat(55_000)
  geometry.x(0, text, 0)
  geometry.work = 0
  geometry.x(0, text, text.length - 3)
  geometry.colAt(0, text, geometry.x(0, text, text.length - 100))
  assert.ok(geometry.work <= 40 * STEP, `work ${geometry.work}`)
  // A changed line is measured again.
  const changed = 'é' + text.slice(1)
  assert.equal(geometry.x(0, changed, 10), reference(changed, 10))
})
