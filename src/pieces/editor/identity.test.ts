// The notice of a file not named: with a workspace it says to save, with none it keeps the old
// words. The frame's half of a save is checked here: a flush and a matching `editor.saved` post
// name the file. A save that names nothing although the notice says to save is pinned here for a
// frame whose workspace is not the tab's, and in worker.test.ts for a workspace not local and a
// file outside the workspace's folder.
import { assert, test } from 'orca/testing'
import { t } from '../../core/i18n'
import { NOTICE_MAX_CHARS } from '../../panel/ui'
import { messages } from './i18n'
import { IdentityStore, notNamedNotice } from './identity'
import { LocateClient, type LocateRequests } from './locate-client'
import { hashText } from './locate'
import type { EditorLocated } from './protocol'

const TEXT = '<isif condition="${pdict.ok}">ok</isif>\n'

/** An editor whose locate answers as given, with its gathering timer run at once. */
function editor(workspaceId: string | null, answer: () => Promise<EditorLocated>) {
  const identity = new IdentityStore()
  const api: LocateRequests = { locate: answer, choose: async () => ({ ok: false }) }
  const client = new LocateClient(api, workspaceId, identity, { setTimer: (run) => void setTimeout(run, 0) })
  return { identity, client }
}

test('the words say that saving names the file, in both languages, on one notice line', () => {
  const en = t(messages, 'en', 'notIdentifiedSave')
  const es = t(messages, 'es', 'notIdentifiedSave')
  assert.equal(en, 'File not identified: save it to turn on links to other files.')
  assert.equal(es, 'Fichero sin identificar: guárdalo para activar enlaces a otros ficheros.')
  for (const text of [en, es, t(messages, 'en', 'notIdentified'), t(messages, 'es', 'notIdentified')])
    assert.ok(text.length <= NOTICE_MAX_CHARS, `${text} is ${text.length} characters`)
})

test('in a workspace the notice says to save, and a flush with a matching saved post names the file', async () => {
  const ways: [string, () => Promise<EditorLocated>][] = [
    // Unsaved edits, a new file, or a walk cut short (one copy found, answered null). With no
    // edits (the cut walk) the tab has nothing to save: that a save of it sends `editor.flush` and
    // `editor.save.before` is Orca's behaviour, not verified; this checks the frame once they come.
    ['no file holds the text', async () => null],
    ['the request failed', async () => Promise.reject(new Error('timeout'))]
  ]
  for (const [why, answer] of ways) {
    const { identity, client } = editor('w', answer)
    await client.locate(TEXT)
    assert.equal(identity.value.state, 'unknown', why)
    assert.equal(notNamedNotice('w'), 'notIdentifiedSave', why)
    // The person saves: Orca flushes this editor, the worker posts the save with its path.
    client.flushed(TEXT)
    assert.equal(await client.saved({ workspaceId: 'w', path: 'app_custom/cartridge/templates/default/home.isml', hash: hashText(TEXT) }, () => TEXT), 'own', why)
    assert.deepEqual(identity.value, { state: 'identified', workspaceId: 'w', path: 'app_custom/cartridge/templates/default/home.isml' }, why)
  }
})

test('a frame whose workspace is not the tab’s: the notice says to save, and the tab’s save names nothing', async () => {
  // The frame reads the focused workspace ('w'); the tab's save is posted with the tab's ('tab').
  let asked = 0
  const { identity, client } = editor('w', async () => {
    asked++
    return null
  })
  await client.locate(TEXT)
  assert.equal(identity.value.state, 'unknown')
  assert.equal(notNamedNotice('w'), 'notIdentifiedSave', 'today the notice says to save')
  client.flushed(TEXT)
  assert.equal(await client.saved({ workspaceId: 'tab', path: 'app_custom/cartridge/templates/default/home.isml', hash: hashText(TEXT) }, () => TEXT), 'other')
  assert.equal(identity.value.state, 'unknown', 'the save names nothing')
  assert.equal(asked, 1, 'another workspace’s save does not even ask again')
})

test('with no workspace a save names nothing, and the notice does not say to save', async () => {
  const { identity, client } = editor(null, async () => null)
  await client.locate(TEXT)
  assert.equal(identity.value.state, 'unknown')
  assert.equal(notNamedNotice(null), 'notIdentified')
  client.flushed(TEXT)
  assert.equal(await client.saved({ workspaceId: null, path: 'home.isml', hash: hashText(TEXT) }, () => TEXT), 'other')
  assert.equal(identity.value.state, 'unknown')
})
