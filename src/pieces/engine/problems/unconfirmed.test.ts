// Names that cannot be confirmed (phase 14), on a small invented checkout: the shop's path is
// complete (`app_shop:app_common`), the outlet's names a cartridge the checkout does not hold
// (`app_outlet:app_common:int_absent`), and `app_spare` is on no path. Each case of the rule by
// file, the cap of their own, and that they are never notified, counted or listed with the others.
import { assert, test } from 'orca/testing'
import { CheckoutIndex } from '../checkout/checkout'
import { MemoryFiles } from '../checkout/memory'
import { committedDw, dwLookup } from '../query/testing'
import { MAX_FILE_PROBLEMS, MAX_UNCONFIRMED_PROBLEMS } from './analyse'
import { CheckoutProblems } from './checkout'
import { listPage, listQuery } from './list'
import { countProblems, countUnconfirmed, newProblems, PROBLEM_SEVERITY, type Problem } from './problem'

const PROJECT = '<?xml version="1.0" encoding="UTF-8"?>\n<projectDescription><name>x</name></projectDescription>\n'

function site(id: string, path: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<site xmlns="http://www.demandware.com/xml/impex/site/2007-04-30" site-id="${id}">\n    <currency>EUR</currency>\n    <custom-cartridges>${path}</custom-cartridges>\n</site>\n`
}

/** A script that renders the templates and reads the keys given, one per line. */
function uses(templates: string[], keys: [key: string, bundle: string][]): string {
  return [
    "var ISML = require('dw/template/ISML');",
    "var Resource = require('dw/web/Resource');",
    ...templates.map((name) => `ISML.renderTemplate('${name}');`),
    ...keys.map(([key, bundle]) => `Resource.msg('${key}', '${bundle}', null);`),
    ''
  ].join('\n')
}

/** A form definition that includes the forms given, then any extra elements. */
function form(includes: string[], extra = ''): string {
  return [
    '<?xml version="1.0"?>',
    '<form xmlns="http://www.demandware.com/xml/form/2008-04-19">',
    ...includes.map((name, i) => `    <include formid="f${i}" name="${name}" />`),
    extra,
    '</form>',
    ''
  ].join('\n')
}

const SHOP = 'cartridges/app_shop'
const OUTLET = 'cartridges/app_outlet'
const COMMON = 'cartridges/app_common'
const SPARE = 'cartridges/app_spare'

/** Every name each file uses: one in no cartridge, one of the outlet, one of the common cartridge, one of the spare cartridge only. */
const TEMPLATES = ['ghost/page', 'outlet/here', 'common/page', 'spare/only']
const KEYS: [string, string][] = [
  ['ghost.key', 'common'],
  ['any.key', 'ghostBundle'],
  ['outlet.here', 'outlet'],
  ['common.here', 'common'],
  ['spare.only', 'spare']
]
const FORMS = ['ghostForm', 'outletForm', 'commonForm', 'spareForm']

function entries(paths: { shop: string; outlet: string }): Record<string, string> {
  const out: Record<string, string> = {
    'sites/site_template/sites/Shop/site.xml': site('Shop', paths.shop),
    'sites/site_template/sites/Outlet/site.xml': site('Outlet', paths.outlet),
    [`${OUTLET}/cartridge/templates/default/outlet/here.isml`]: '<div></div>\n',
    [`${OUTLET}/cartridge/templates/resources/outlet.properties`]: 'outlet.here=Here\n',
    [`${OUTLET}/cartridge/forms/default/outletForm.xml`]: form([]),
    [`${COMMON}/cartridge/templates/default/common/page.isml`]: '<div></div>\n',
    [`${COMMON}/cartridge/templates/resources/common.properties`]: 'common.here=Here\n',
    [`${COMMON}/cartridge/forms/default/commonForm.xml`]: form([]),
    [`${SPARE}/cartridge/templates/default/spare/only.isml`]: '<div></div>\n',
    [`${SPARE}/cartridge/templates/resources/spare.properties`]: 'spare.only=Only\n',
    [`${SPARE}/cartridge/forms/default/spareForm.xml`]: form([])
  }
  for (const root of [SHOP, OUTLET, COMMON, SPARE]) {
    out[`${root}/.project`] = PROJECT
    out[`${root}/cartridge/scripts/uses.js`] = uses(TEMPLATES, KEYS)
    out[`${root}/cartridge/forms/default/uses.xml`] = form(FORMS)
  }
  return out
}

async function check(paths = { shop: 'app_shop:app_common', outlet: 'app_outlet:app_common:int_absent' }, changes: Record<string, string> = {}) {
  const files = new MemoryFiles({ ...entries(paths), ...changes })
  const index = new CheckoutIndex(files, { dw: dwLookup })
  await index.build()
  const problems = new CheckoutProblems(index, files, () => committedDw())
  await problems.run(null)
  return { index, files, problems }
}

/** A file's problems as `code name-or-key cartridges`, in the order of the text. */
function codes(problems: readonly Problem[]): string[] {
  return problems.map((each) => [each.code, each.args.name ?? each.args.key ?? each.args.bundle, each.args.cartridges ?? each.args.storefronts].filter(Boolean).join(' '))
}

test('the four codes are of the severity unconfirmed, below info', () => {
  for (const code of ['template_unconfirmed', 'resource_unconfirmed', 'bundle_unconfirmed', 'form_include_unconfirmed'] as const) assert.equal(PROBLEM_SEVERITY[code], 'unconfirmed')
  assert.equal(Object.values(PROBLEM_SEVERITY).filter((each) => each === 'unconfirmed').length, 4)
})

test('a file on the complete path only: a name missing everywhere is a warning, as today', async () => {
  const { problems } = await check()
  assert.deepEqual(codes(problems.problemsOf(`${SHOP}/cartridge/scripts/uses.js`)), [
    'template_missing ghost/page',
    'template_missing outlet/here',
    'template_missing spare/only',
    'resource_missing ghost.key',
    'bundle_missing ghostBundle',
    'resource_missing outlet.here',
    'resource_missing spare.only'
  ])
  assert.deepEqual(codes(problems.problemsOf(`${SHOP}/cartridge/forms/default/uses.xml`)), ['form_include_missing ghostForm', 'form_include_missing outletForm', 'form_include_missing spareForm'])
})

test('a file on the incomplete path only: a name in no cartridge of the checkout is unconfirmed, with how many cartridges are missing', async () => {
  const { problems } = await check()
  const script = problems.problemsOf(`${OUTLET}/cartridge/scripts/uses.js`)
  assert.deepEqual(codes(script), ['template_unconfirmed ghost/page 1', 'resource_unconfirmed ghost.key 1', 'bundle_unconfirmed ghostBundle 1'])
  assert.ok(script.every((each) => each.severity === 'unconfirmed'))
  assert.deepEqual(script[1].args, { key: 'ghost.key', bundle: 'common', cartridges: '1' })
  assert.deepEqual(script[2].args, { bundle: 'ghostBundle', cartridges: '1' })
  assert.deepEqual(codes(problems.problemsOf(`${OUTLET}/cartridge/forms/default/uses.xml`)), ['form_include_unconfirmed ghostForm 1'])
})

test('the count is of distinct missing cartridges across the file’s paths, never their names', async () => {
  const { problems } = await check({ shop: 'app_shop:app_common:int_absent', outlet: 'app_outlet:app_common:int_absent:int_other' })
  const common = problems.problemsOf(`${COMMON}/cartridge/scripts/uses.js`)
  assert.deepEqual(codes(common), ['template_unconfirmed ghost/page 2', 'resource_unconfirmed ghost.key 2', 'bundle_unconfirmed ghostBundle 2'])
  for (const each of common) assert.ok(!JSON.stringify(each.args).includes('int_'), JSON.stringify(each.args))
})

test('a file on both paths: a name missing on the complete one is the weaker warning, unchanged', async () => {
  const { problems } = await check()
  assert.deepEqual(codes(problems.problemsOf(`${COMMON}/cartridge/scripts/uses.js`)), [
    'template_partial ghost/page Shop',
    'template_partial outlet/here Shop',
    'template_partial spare/only Shop',
    'resource_partial ghost.key Shop',
    'resource_partial any.key Shop',
    'resource_partial outlet.here Shop',
    'resource_partial spare.only Shop'
  ])
  assert.deepEqual(codes(problems.problemsOf(`${COMMON}/cartridge/forms/default/uses.xml`)), ['form_include_partial ghostForm Shop', 'form_include_partial outletForm Shop', 'form_include_partial spareForm Shop'])
})

test('a name a cartridge of the incomplete path has, or one only a cartridge on no path has, gives nothing', async () => {
  const { problems } = await check()
  const names = problems.problemsOf(`${OUTLET}/cartridge/scripts/uses.js`).map((each) => each.args.name ?? each.args.key)
  for (const found of ['outlet/here', 'common/page', 'spare/only', 'outlet.here', 'common.here', 'spare.only']) assert.ok(!names.includes(found), found)
  const forms = problems.problemsOf(`${OUTLET}/cartridge/forms/default/uses.xml`).map((each) => each.args.name)
  for (const found of ['outletForm', 'commonForm', 'spareForm']) assert.ok(!forms.includes(found), found)
})

test('a file on no path gets nothing', async () => {
  const { problems } = await check()
  assert.deepEqual(problems.problemsOf(`${SPARE}/cartridge/scripts/uses.js`), [])
  assert.deepEqual(problems.problemsOf(`${SPARE}/cartridge/forms/default/uses.xml`), [])
})

test('they are cut at a cap of their own, after the others: no warning is pushed out', async () => {
  const ghosts = Array.from({ length: MAX_UNCONFIRMED_PROBLEMS + 50 }, (_, i) => `ghost${i}`)
  const unknown = Array.from({ length: MAX_FILE_PROBLEMS }, (_, i) => `    <section formid="s${i}" />`).join('\n')
  const path = `${OUTLET}/cartridge/forms/default/uses.xml`
  const { problems } = await check(undefined, { [path]: form(ghosts, unknown) })
  const found = problems.problemsOf(path)
  // The includes come first in the text, the unknown elements after them: every warning is kept.
  assert.equal(found.filter((each) => each.code === 'form_unknown_element').length, MAX_FILE_PROBLEMS)
  assert.equal(found.filter((each) => each.code === 'form_include_unconfirmed').length, MAX_UNCONFIRMED_PROBLEMS)
  assert.equal(found.length, MAX_FILE_PROBLEMS + MAX_UNCONFIRMED_PROBLEMS)
  // In the order of the text, the first includes kept.
  assert.deepEqual(found.slice(0, 2).map((each) => each.args.name), ['ghost0', 'ghost1'])
  assert.ok(found.every((each, i) => i === 0 || found[i - 1].start <= each.start))
  // One warning past the cap of the unconfirmed ones is kept too.
  const one = await check(undefined, { [path]: form(ghosts, '    <section formid="last" />') })
  assert.deepEqual(
    codes(one.problems.problemsOf(path)).filter((each) => !each.startsWith('form_include_unconfirmed')),
    ['form_unknown_element']
  )
})

test('never notified, alone or beside others: a save that brings only names that cannot be confirmed tells nothing', async () => {
  const { problems } = await check()
  const path = `${OUTLET}/cartridge/scripts/uses.js`
  const alone = problems.takeText(path, uses(['ghost/other', 'ghost/third'], [['ghost.more', 'common']]))
  assert.deepEqual(codes(alone.after), ['template_unconfirmed ghost/other 1', 'template_unconfirmed ghost/third 1', 'resource_unconfirmed ghost.more 1'])
  assert.deepEqual(codes(alone.before), ['template_unconfirmed ghost/page 1', 'resource_unconfirmed ghost.key 1', 'bundle_unconfirmed ghostBundle 1'])
  assert.equal(newProblems(alone.before, alone.after), 0)
  const formPath = `${OUTLET}/cartridge/forms/default/uses.xml`
  const mixed = problems.takeText(formPath, form(['ghostForm', 'ghostTwo'], '    <section formid="x" />'))
  assert.deepEqual(codes(mixed.after), ['form_include_unconfirmed ghostForm 1', 'form_include_unconfirmed ghostTwo 1', 'form_unknown_element'])
  assert.equal(newProblems(mixed.before, mixed.after), 1)
  assert.equal(newProblems([], mixed.after), 1)
})

test('counted apart: not in the counts, the files with problems, or All; listed under their own filter alone', async () => {
  const { problems } = await check()
  const outletScript = `${OUTLET}/cartridge/scripts/uses.js`
  const entries = problems.entries()
  assert.equal(countUnconfirmed(entries.map(([, list]) => list)), problems.unconfirmedCount())
  assert.equal(problems.unconfirmedCount(), 4)
  assert.equal(problems.unconfirmedFileCount(), 2)
  // Only the shop's and the common cartridge's files have counted problems.
  assert.equal(problems.fileCount(), 4)
  assert.deepEqual(problems.counts(), countProblems(entries.map(([, list]) => list)))
  assert.equal(problems.counts().warning + problems.counts().info, entries.flatMap(([, list]) => list).filter((each) => each.severity !== 'unconfirmed').length)
  const all = listPage(entries, listQuery({ severity: 'all', limit: 100 }))
  assert.ok(!all.page.some((file) => file.path === outletScript))
  assert.ok(all.page.every((file) => file.problems.every((each) => each.severity !== 'unconfirmed')))
  assert.equal(all.matching.files, 4)
  const own = listPage(entries, listQuery({ severity: 'unconfirmed', limit: 100 }))
  assert.deepEqual(own.page.map((file) => file.path).sort(), [`${OUTLET}/cartridge/forms/default/uses.xml`, outletScript])
  assert.equal(own.matching.problems, 4)
  // A file listed under the filter of names that cannot be confirmed counts none of them.
  assert.deepEqual(own.page[0].counts, { error: 0, warning: 0, info: 0 })
})
