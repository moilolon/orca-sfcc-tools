// The notice of a file not named: it says that saving names the file exactly where a save does
// (an editor of a workspace, whatever left it unnamed), and keeps the old words where it does not
// (an editor with no workspace).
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

test('in a workspace every way of not naming the file says to save, and the save names it', async () => {
  const ways: [string, () => Promise<EditorLocated>][] = [
    // Unsaved edits or a new file; a walk cut short (one copy found, answered null): the same answer.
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

test('with no workspace a save names nothing, and the notice does not say to save', async () => {
  const { identity, client } = editor(null, async () => null)
  await client.locate(TEXT)
  assert.equal(identity.value.state, 'unknown')
  assert.equal(notNamedNotice(null), 'notIdentified')
  client.flushed(TEXT)
  assert.equal(await client.saved({ workspaceId: null, path: 'home.isml', hash: hashText(TEXT) }, () => TEXT), 'other')
  assert.equal(identity.value.state, 'unknown')
})
