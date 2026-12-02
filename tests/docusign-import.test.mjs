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
  for (const [index, category] of [[0, /Duplicate envelope/], [123, /Deleted folder/], [122, /finish in Docusign/],
   [124, /did not map/], [125, /PDFs/]]) {
   const source = Object.keys(fixture.byEnvelope)[index]
   assert.ok(preview.notCarried.some(row => row.entity === 'envelopes' && row.id === source && category.test(row.reason)))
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

  const senderEmail = sample[0][0].envelope.sender.email
  await h.post('/auth/magic-link', { email: senderEmail }, '', 202)
  const message = await h.mail(senderEmail)
  const link = new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  const sender = (await h.post('/auth/confirm', { token: link.searchParams.get('token') }, '', 303)).cookie
  const dashboard = (await h.send('/api/inkwell/envelopes?status=imported', undefined, sender)).value
  const owned = Object.values(fixture.byEnvelope).filter(d => d.envelope.sender.email === senderEmail &&
   preview.carried.some(item => item.entity === 'envelopes' && item.id === d.envelope.envelopeId))
  assert.equal(dashboard.counts.imported, owned.length)
  const accessible = '/api/inkwell/envelopes/' + sample[0][1]
  const other = preview.carried.find(item => item.entity === 'envelopes' && fixture.byEnvelope[item.id].envelope.sender.email !== senderEmail)
  for (const path of ['', '/verify', '/artifacts/provider-0', '/artifacts/provider-audit']) {
   assert.equal((await h.send(accessible + path, undefined, sender)).status, 200)
   assert.equal((await h.send('/api/inkwell/envelopes/' + other.target + path, undefined, sender)).status, 403)
  }
  await post('preview', fixture, 403, {}, sender)
  await post('apply', fixture, 403, headers, sender)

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

function oneAgreement(index = 0) {
 const row = fixture.envelopePages[0].envelopes[index]
 const detail = fixture.byEnvelope[row.envelopeId]
 const user = fixture.userPages.flatMap(page => page.users).find(u => u.userId === detail.envelope.sender.userId)
 return structuredClone({ format: fixture.format, accountId: fixture.accountId,
  userPages: [{ users: [user] }], envelopePages: [{ envelopes: [row] }], byEnvelope: { [row.envelopeId]: detail } })
}

test('Docusign import checks source boundaries and reconciles exceptions', async t => {
 const h = await harness()
 const preview = async input => (await h.post(route + 'preview', input)).value
 const apply = async input => {
  const receipt = await preview(input)
  return (await h.post(route + 'apply', input, h.owner, 200, { 'x-import-fingerprint': receipt.fingerprint })).value
 }
 try {
  for (const [name, alter] of [
   ['foreign sender account', d => { d.envelope.sender.accountId = 'a0000000-0000-4000-8000-000000000099' }],
   ['foreign document list', d => { d.documents.envelopeId = fixture.envelopePages[0].envelopes[1].envelopeId }],
   ['foreign document URI', d => { d.documents.envelopeDocuments[0].uri = fixture.byEnvelope[fixture.envelopePages[0].envelopes[1].envelopeId].documents.envelopeDocuments[0].uri }],
   ['source document purge', d => { d.envelope.purgeState = 'documents_and_metadata_queued' }],
   ['source deletion timestamp', d => { d.envelope.deletedDateTime = '2026-10-01T12:34:56Z' }],
  ]) await t.test(name, async () => {
   const input = oneAgreement()
   alter(Object.values(input.byEnvelope)[0])
   const receipt = await apply(input)
   assert.equal(receipt.counts.envelopes.notCarried, 1)
   assert.equal(receipt.counts.documents.carried, 0)
   assert.equal(await h.db.prepare('SELECT count(*) AS n FROM iw_envelopes').first('n'), 0)
  })
  await t.test('a later listing of the same envelope preserves its deletion', async () => {
   const input = oneAgreement(16), rows = input.envelopePages[0].envelopes
   rows.push({ ...rows[0], deletedDateTime: '2026-10-01T12:34:56Z' })
   const receipt = await apply(input)
   assert.equal(receipt.counts.envelopes.notCarried, 2)
   assert.equal(receipt.counts.documents.carried, 0)
  })
  await t.test('a missing last page cannot turn a reported total into a successful partial receipt', async () => {
   const input = oneAgreement()
   Object.assign(input.userPages[0], { startPosition: '0', endPosition: '0', totalSetSize: '2' })
   assert.equal((await h.send(route + 'preview', input, h.owner)).status, 400)
  })
  await t.test('preserve a locked source login and its envelopes as exceptions', async () => {
   const input = oneAgreement(6)
   input.userPages[0].users[0].loginStatus = 'password_locked'
   const receipt = await apply(input)
   assert.equal(receipt.counts.users.notCarried, 1)
   assert.equal(receipt.counts.envelopes.notCarried, 1)
   assert.equal(await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(input.userPages[0].users[0].email).first(), null)
  })
  await t.test('conflicting directory entries cannot select a permission by listing order', async () => {
   const input = oneAgreement(14), users = input.userPages[0].users
   users.push({ ...users[0], userStatus: 'Closed' })
   for (const rows of [users, [...users].reverse()]) {
    input.userPages[0].users = rows
    const receipt = await apply(input)
    assert.equal(receipt.counts.users.notCarried, 2)
    assert.equal(receipt.counts.envelopes.notCarried, 1)
    assert.equal(await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(users[0].email).first(), null)
   }
  })
  await t.test('the receipt distinguishes uncollected response sets from an empty export', async () => {
   const input = oneAgreement(15), detail = Object.values(input.byEnvelope)[0]
   delete detail.customFields
   delete detail.attachments
   const receipt = await preview(input)
   assert.equal(receipt.counts.envelopes.carried, 1)
   for (const key of ['customFields', 'attachments']) assert.ok(receipt.notes.some(note =>
    note.id === detail.envelope.envelopeId && note.reason.includes(key)))
  })
  await t.test('a signed-out active member keeps access', async () => {
   const input = oneAgreement(17), user = input.userPages[0].users[0]
   user.loginStatus = 'false'
   assert.equal((await preview(input)).counts.users.carried, 1)
  })
  await t.test('a contradictory admin label grants no administrator role', async () => {
   const input = oneAgreement(18), user = input.userPages[0].users[0]
   user.permissionProfileName = 'DS Admin'
   user.isAdmin = 'false'
   const receipt = await apply(input)
   assert.equal(receipt.counts.users.notCarried, 1)
   assert.equal(await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(user.email).first(), null)
  })
  await t.test('carried member receipt identifies unmapped user settings', async () => {
   const input = oneAgreement(7)
   input.userPages[0].users[0].subscribe = 'true'
   const receipt = await apply(input)
   assert.equal(receipt.counts.users.carried, 1)
   assert.ok(receipt.notes.some(note => note.id === input.userPages[0].users[0].userId && note.reason.includes('subscribe')))
  })
  await t.test('embedded developer attachments follow the attachment access policy', async () => {
   const input = oneAgreement(8), detail = Object.values(input.byEnvelope)[0]
   detail.envelope.envelopeAttachments = [{ attachmentId: 'private-ledger', accessControl: 'Sender', data: 'local-test-data' }]
   const receipt = await apply(input)
   assert.deepEqual(receipt.counts.attachments, { in: 1, carried: 0, notCarried: 1 })
   assert.ok(receipt.notCarried.some(row => row.entity === 'attachments' && row.id === 'private-ledger'))
   const id = receipt.carried.find(row => row.entity === 'envelopes').target
   const stored = (await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)).value.envelope
   assert.ok(!Object.hasOwn(stored.docusign.envelope, 'envelopeAttachments'))
  })
  await t.test('omit access credentials and inline file bodies from readable metadata', async () => {
   const input = oneAgreement(9), detail = Object.values(input.byEnvelope)[0]
   detail.envelope.sender.activationAccessCode = 'test-only'
   detail.envelope.lockInformation = { lockToken: 'test-only' }
   detail.documents.envelopeDocuments[0].documentBase64 = detail.pdfs['1']
   const receipt = await apply(input)
   const id = receipt.carried.find(row => row.entity === 'envelopes').target
   const evidence = (await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)).value.envelope.docusign
   assert.ok(!Object.hasOwn(evidence.envelope.sender, 'activationAccessCode'))
   assert.ok(!Object.hasOwn(evidence.envelope.lockInformation, 'lockToken'))
   assert.ok(!Object.hasOwn(evidence.documents.envelopeDocuments[0], 'documentBase64'))
   for (const key of ['activationAccessCode', 'lockToken', 'documentBase64']) assert.ok(receipt.notes.some(note => note.reason.includes(key)))
  })
  await t.test('replay respects a removed destination account', async () => {
   const input = oneAgreement(10), user = input.userPages[0].users[0]
   const first = await apply(input)
   const id = first.carried.find(row => row.entity === 'users').target
   await h.db.batch([h.db.prepare('DELETE FROM iw_member_roles WHERE operator_id=?').bind(id),
    h.db.prepare('DELETE FROM oa_operators WHERE id=?').bind(id)])
   const receipt = await apply(input)
   assert.equal(receipt.counts.users.notCarried, 1)
   assert.equal(await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(user.email).first(), null)
  })
  await t.test('UUID spelling cannot recreate erased custody', async () => {
   const input = oneAgreement(11)
   const first = await apply(input)
   await h.post('/api/inkwell/erase', { id: first.carried.find(row => row.entity === 'envelopes').target, confirmation: 'ERASE' })
   const row = input.envelopePages[0].envelopes[0], original = row.envelopeId, detail = input.byEnvelope[original]
   row.envelopeId = original.toUpperCase()
   detail.envelope.envelopeId = detail.documents.envelopeId = row.envelopeId
   input.byEnvelope = { [row.envelopeId]: detail }
   const receipt = await apply(input)
   assert.equal(receipt.counts.envelopes.carried, 0)
   assert.match(receipt.notCarried.find(r => r.entity === 'envelopes').reason, /erased/)
  })
  await t.test('custody verification detects a changed retention clock', async () => {
   const receipt = await apply(oneAgreement(12))
   const id = receipt.carried.find(row => row.entity === 'envelopes').target
   await h.db.prepare("UPDATE iw_envelopes SET data=json_set(data,'$.source.terminalAt','2000-01-01T00:00:00Z') WHERE id=?").bind(id).run()
   assert.equal((await h.send('/api/inkwell/envelopes/' + id + '/verify', undefined, h.owner)).value.ok, false)
  })
 } finally { await h.close() }
})

test('Docusign import clocks, hold and erasure survive the ordinary retention and archive workflows', async () => {
 const h = await harness({ mailProvider: 'none' })
 try {
  const records = []
  for (const index of [0, 1]) {
   const input = oneAgreement(index), detail = Object.values(input.byEnvelope)[0]
   if (index === 1) delete detail.envelope.completedDateTime
   const receipt = (await h.post(route + 'preview', input)).value
   await h.post(route + 'apply', input, h.owner, 200, { 'x-import-fingerprint': receipt.fingerprint })
   const id = receipt.carried.find(row => row.entity === 'envelopes').target
   const path = '/api/inkwell/envelopes/' + id
   const record = (await h.send(path, undefined, h.owner)).value.envelope
   const basis = index === 0 ? detail.envelope.completedDateTime : record.events[0].at
   records.push({ id, path, ended: new Date(basis).toISOString() })
  }
  const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  await h.command('account.retention', { years: 1 })
  const due = new Date(records[1].ended)
  due.setUTCFullYear(due.getUTCFullYear() + 1)
  await h.scheduled(due.getTime())
  for (const [index, { ended, path }] of records.entries()) {
   const record = (await h.send(path, undefined, h.owner)).value.envelope
   const warning = record.events.find(e => e.action === 'envelope.retention_warned')
   assert.equal(warning.detail.endedAt, ended)
   if (index === 1) assert.match(warning.detail.basis, /terminal time not in the source/)
  }
  await h.command('envelope.hold', { id: records[1].id, reason: 'Retention review' })
  await h.post('/api/inkwell/erase', { id: records[1].id, confirmation: 'ERASE' }, h.owner, 409)
  await h.scheduled(due.getTime() + 30 * 86400000)
  assert.equal((await h.send(records[0].path, undefined, h.owner)).status, 404)
  assert.equal((await h.send(records[1].path + '/verify', undefined, h.owner)).value.ok, true)
  const laterJournal = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const destination = await harness()
  try {
   const restore = await destination.post('/api/inkwell/archive/restore', { archive, laterJournal }, destination.owner, 400)
   assert.match(restore.value.error, /erasure_epoch/)
   assert.equal((await destination.send(records[0].path, undefined, destination.owner)).status, 404)
  } finally { await destination.close() }
 } finally { await h.close() }
})
