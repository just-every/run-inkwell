import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { harness } from './harness.mjs'

const fixture = JSON.parse(await readFile(new URL('./fixtures/docusign/account.json', import.meta.url), 'utf8'))
const route = '/api/inkwell/docusign-import/'
const counts = {
 users: [48, 45, 3], envelopes: [128, 122, 6], recipients: [294, 284, 10],
 documents: [157, 152, 5], certificates: [105, 102, 3], auditEvents: [378, 366, 12],
 customFields: [252, 244, 8], attachments: [5, 0, 5],
}

test('Docusign file import reconciles every source row, preserves custody, and replays without contacting people', async () => {
 const h = await harness({ bindings: { OWNER_EMAIL: 'owner@example.com' } })
 const post = async (action, value, status = 200, headers = {}, cookie = h.owner) =>
  (await h.post(route + action, value, cookie, status, headers)).value
 try {
  await post('preview', fixture, 401, {}, '')
  await post('preview', fixture, 403, { origin: 'https://other.example.com' })
  await post('preview', fixture, 403, { authorization: 'Bearer synthetic' })
  await post('preview', { ...fixture, userPages: fixture.userPages.slice(0, 1) }, 400)
  await post('apply', fixture, 400)

  const preview = await post('preview', fixture)
  assert.deepEqual(Object.fromEntries(Object.entries(preview.counts).map(([kind, row]) =>
   [kind, [row.in, row.carried, row.notCarried]])), counts)
  for (const [kind, [input, carried, skipped]] of Object.entries(counts)) {
   assert.equal(input, carried + skipped)
   assert.equal(preview.carried.filter(row => row.entity === kind).length, carried)
   assert.equal(preview.notCarried.filter(row => row.entity === kind && row.reason).length, skipped)
  }
  for (const reason of [/Duplicate envelope/, /Deleted folder/, /finish in Docusign/, /did not map/, /PDFs/, /permission profile/]) {
   assert.ok(preview.notCarried.some(item => reason.test(item.reason)), 'receipt has reason ' + reason)
  }
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_envelopes').first('count'), 0)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM oa_operators').first('count'), 1)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_docusign_sources').first('count'), 0)
  const headers = { 'x-import-fingerprint': preview.fingerprint }
  const changed = structuredClone(fixture)
  Object.values(changed.byEnvelope)[0].envelope.emailBlurb += ' Altered.'
  await post('apply', changed, 409, headers)
  const sample = [1, 2, 4, 11, 13].map(n => {
   const source = `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
   return [fixture.byEnvelope[source], preview.carried.find(row => row.entity === 'envelopes' && row.id === source).target]
  })
  // A database failure cannot publish a prefix of the approved records or accounts.
  await h.db.prepare(`CREATE TRIGGER interrupt_docusign BEFORE INSERT ON iw_envelopes WHEN NEW.id='${sample[3][1]}'
   BEGIN SELECT RAISE(ABORT,'test Docusign interruption'); END`).run()
  await post('apply', fixture, 500, headers)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM oa_operators').first('count'), 1)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_envelopes').first('count'), 0)
  await h.db.prepare('DROP TRIGGER interrupt_docusign').run()
  assert.deepEqual(await post('apply', fixture, 200, headers), preview)

  const people = (await h.send('/api/inkwell', undefined, h.owner)).value.people
  assert.equal(people.length, 45)
  for (const u of fixture.userPages.flatMap(page => page.users)) {
   const person = people.find(person => person.email === u.email)
   if (u.userStatus !== 'Active' || u.permissionProfileName === 'DS Viewer') assert.equal(person, undefined)
   else if (u.email !== 'owner@example.com') {
    assert.equal(person.name, u.userName)
    assert.equal(person.role, u.permissionProfileName === 'DS Admin' ? 'admin' : 'sender')
   }
  }
  assert.equal((await h.send('/api/inkwell/envelopes?status=imported', undefined, h.owner)).value.counts.imported, 122)
  for (const [source, id] of sample) {
   const base = '/api/inkwell/envelopes/' + id
   const { value: { envelope } } = await h.send(base, undefined, h.owner)
   assert.equal(envelope.status, 'imported')
   assert.equal(envelope.title, source.envelope.emailSubject)
   assert.equal(people.find(p => p.id === envelope.createdBy).email, source.envelope.sender.email)
   for (const [key, expected] of Object.entries({ envelope: source.envelope, recipients: source.recipients,
    documents: source.documents, customFields: source.customFields, audit: source.auditEvents })) {
    assert.deepEqual(envelope.docusign[key], expected, key)
   }
   assert.deepEqual((await h.send(base + '/artifacts/provider-audit', undefined, h.owner)).value, source.auditEvents)
   for (const file of envelope.docusign.artifacts) {
    const expected = Buffer.from(source.pdfs[file.sourceId], 'base64')
    const actual = await h.send(base + '/artifacts/' + file.kind, undefined, h.owner)
    assert.deepEqual(Buffer.from(actual.bytes), expected)
    assert.equal(file.sha256, createHash('sha256').update(expected).digest('hex'))
    assert.equal((await h.send(base + '/artifacts/' + file.kind)).status, 401)
   }
   assert.equal((await h.send(base + '/verify', undefined, h.owner)).value.ok, true)
   assert.equal((await h.send(base)).status, 401)
  }
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_signers').first('count'), 0)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM oa_tokens').first('count'), 0)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_mail').first('count'), 0)
  assert.equal(h.attempted().length, 0)
  assert.deepEqual(await post('preview', fixture), preview)
  assert.deepEqual(await post('apply', fixture, 200, headers), preview)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_events').first('count'), 122)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM iw_docusign_sources').first('count'), 167)

  const archived = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const restored = await harness({ bindings: { OWNER_EMAIL: 'owner@example.com' } })
  try {
   await restored.post('/api/inkwell/archive/restore', { archive: archived })
   assert.equal((await restored.send('/api/inkwell/envelopes/' + sample[0][1] + '/verify', undefined, restored.owner)).value.ok, true)
  } finally {
   await restored.close()
  }
  const erased = sample[0][1]
  await h.post('/api/inkwell/erase', { id: erased, confirmation: 'ERASE' })
  await post('apply', fixture, 409, headers)
  const later = await post('preview', fixture)
  assert.ok(later.notCarried.some(row => row.id === sample[0][0].envelope.envelopeId && /erased/.test(row.reason)))
  await post('apply', fixture, 200, { 'x-import-fingerprint': later.fingerprint })
  assert.equal((await h.send('/api/inkwell/envelopes/' + erased, undefined, h.owner)).status, 404)
 } finally {
  await h.close()
 }
})
