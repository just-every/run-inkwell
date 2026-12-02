import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { harness } from './harness.mjs'

// Preserve the BOM and exercise CRLF, including inside a quoted subject.
const csv = (await readFile(new URL('./fixtures/docusign/envelope-recipient-report.csv', import.meta.url), 'utf8')).replace(/\r?\n/g, '\r\n')
const input = { account: '842617593', fallbackAdmin: 'owner@harbour.example', csv }
const previewPath = '/api/inkwell/remote-import/docusign/preview'
const applyPath = '/api/inkwell/remote-import/apply'
const envelopesPath = '/api/inkwell/envelopes'

test('Docusign report imports private terminal history with reviewed ownership and duplicate-free replay', async () => {
 const h = await harness()
 try {
  const first = await h.invite('first@example.test', 'member')
  const second = await h.invite('second@example.test', 'member')
  for (const cookie of [first, second]) {
   const { actor } = (await h.send('/api/inkwell', undefined, cookie)).value
   await h.command('member.role', { operatorId: actor.id, role: 'sender' })
  }
  const mailCount = h.sent()
  await h.post(previewPath, input, '', 401)
  await h.post(previewPath, input, first, 403)
  await h.post(previewPath, input, h.owner, 403, { origin: 'https://foreign.example.test' })
  const foreign = await h.post(previewPath, { ...input, csv: csv.replace(input.account, '987654321') }, h.owner, 400)
  assert.match(foreign.value.error, /different Docusign sender account/)
  const malformed = await h.post(previewPath, { ...input, csv: csv.replace('"Renewal, plan ""Café"""', '"Renewal, plan ""Café"""x') }, h.owner, 400)
  assert.match(malformed.value.error, /Malformed quoting in CSV record 2/)
  const missing = await h.post(previewPath, { ...input, csv: csv.replace('Recipient ID', 'Unknown') }, h.owner, 400)
  assert.match(missing.value.error, /Add these Docusign report columns: Recipient ID/)
  const preview = (await h.post(previewPath, input)).value
  assert.deepEqual(preview.counts, { agreements: 7, templates: 0 })
  assert.deepEqual(preview.states, { completed: 5, declined: 1, voided: 1 })
  assert.deepEqual(preview.omittedColumns, ['Recipient Company Name'], 'only omitted columns with source values are reported')
  const issues = preview.unmapped.map(issue => issue.reason).join('\n')
  for (const expected of [/Duplicate recipient row/, /No matching active member for .*former@example.test/, /invalid date or time/,
   /Skipped source status sent/, /Skipped source status delivered/, /Conflicting Sender Email/,
   /Missing Sender Account ID/, /Missing or invalid Envelope ID/]) assert.match(issues, expected)
  assert.deepEqual((await h.send(envelopesPath, undefined, h.owner)).value.envelopes, [])
  const apply = { previewId: preview.previewId, fingerprint: preview.fingerprint }
  await h.post(applyPath, { ...apply, fingerprint: 'changed' }, h.owner, 409)
  await h.post(applyPath, apply, first, 403)
  await h.post(applyPath, apply)
  await h.post(applyPath, apply)
  const [known, declined, voided, multiline, blankSubject, blankRecipient, blankSender] = preview.items
  const read = async (item, cookie = h.owner) => (await h.send(envelopesPath + '/' + item.id, undefined, cookie)).value.envelope
  const a = await read(known, first)
  assert.equal(a.status, 'imported')
  assert.equal(a.title, 'Renewal, plan "Café"')
  assert.equal(a.source.provider, 'docusign')
  assert.equal(a.source.account, input.account)
  assert.equal(a.source.sentAt, '2026-10-05T09:14:00.000Z')
  assert.equal(a.source.terminalAt, '2026-10-06T12:03:52.000Z')
  assert.equal(a.source.completionTime, '01:02:49')
  assert.equal(a.source.completionAt, a.source.terminalAt)
  assert.equal(a.source.statusChangedAt, a.source.terminalAt)
  assert.deepEqual(a.source.recipients.map(r => [r.name, r.email, r.order, r.type]), [
   ['Anaïs Dubois', 'anais@example.test', 1, 'Signer'],
   ['王 小明', '', 1, 'Certified Delivery'],
   ['Oskar Berg', 'oskar@example.test', 2, 'Signer'],
  ])
  assert.equal((await read(declined, second)).source.terminalAt, '2026-10-07T15:42:00.000Z')
  assert.equal((await read(declined, second)).source.reason, 'Revise rates, including fuel.')
  assert.equal((await read(declined, second)).source.recipients[0].declineReason, 'Revise rates, including fuel.')
  assert.equal((await read(voided)).source.terminalAt, '2026-10-08T09:40:00.000Z')
  assert.equal(voided.owner, input.fallbackAdmin)
  assert.equal(blankSender.owner, input.fallbackAdmin)
  assert.equal((await read(multiline, first)).title, 'Advisory services\r\nOctober statement')
  assert.match((await read(blankSubject, second)).title, /^Docusign envelope /)
  assert.equal((await read(blankSubject, second)).source.basis, 'terminal time not in the source')
  assert.equal((await read(blankRecipient, second)).source.recipients[0].signedAt, '2026-10-06T00:00:00.000Z')
  assert.equal((await h.send(envelopesPath + '/' + known.id, undefined, second)).status, 403)
  assert.equal((await h.send(envelopesPath + '/' + voided.id, undefined, first)).status, 403)
  assert.equal((await h.send(envelopesPath + '/' + known.id + '/artifacts/audit', undefined, second)).status, 403)
  assert.equal((await h.send(envelopesPath + '/' + known.id + '/artifacts/original', undefined, first)).status, 404)
  await h.command('envelope.approve', { id: known.id, eligible: true }, first, 409)
  assert.equal(h.sent(), mailCount)
  const retry = (await h.post(previewPath, input)).value
  assert.equal(retry.counts.agreements, 0)
  assert.equal(retry.unmapped.filter(v => /Already imported/.test(v.reason)).length, 7)
  assert.equal((await h.send(envelopesPath, undefined, h.owner)).value.envelopes.length, 7)

  const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  assert.ok(!archive.ndjson.includes('Harbour Advisory'))
  const other = await harness()
  try {
   await other.post(applyPath, apply, other.owner, 409)
   assert.equal((await other.send(envelopesPath + '/' + known.id, undefined, other.owner)).status, 404)
   await other.post('/api/inkwell/archive/restore', { archive })
   assert.deepEqual((await other.send(envelopesPath + '/' + known.id, undefined, other.owner)).value.envelope.source, a.source)
   assert.equal((await other.post(previewPath, input)).value.counts.agreements, 0, 'restore preserves deduplication')
  } finally { await other.close() }

  await h.command('envelope.hold', { id: known.id, reason: 'Retain source history' })
  await h.post('/api/inkwell/erase', { id: known.id, confirmation: 'ERASE' }, h.owner, 409)
  await h.command('envelope.lift_hold', { id: known.id })
  await h.post('/api/inkwell/erase', { id: known.id, confirmation: 'ERASE' })
  assert.equal((await h.post(previewPath, input)).value.counts.agreements, 0, 're-import cannot recreate erased history')

  const day = 86_400_000
  const due = Date.parse('2027-10-07T15:42:00.000Z')
  await h.command('account.retention', { years: 1 })
  await h.scheduled(due - 30 * day - 1)
  assert.ok(!(await read(declined)).events.some(e => e.action === 'envelope.retention_warned'))
  assert.match((await h.mail(input.fallbackAdmin, 'Advisory services October statement')).text, /Advisory services\r\nOctober statement/)
  await h.scheduled(due - 30 * day)
  const warning = (await read(declined)).events.find(e => e.action === 'envelope.retention_warned')
  assert.equal(warning.detail.endedAt, '2026-10-07T15:42:00.000Z')
  assert.match((await h.mail(input.fallbackAdmin, 'Freight renewal')).text, /2027-10-07/)
  await h.scheduled(due)
  assert.equal((await h.send(envelopesPath + '/' + declined.id, undefined, h.owner)).status, 404)
  assert.equal((await h.post(previewPath, input)).value.counts.agreements, 0, 're-import cannot recreate purged history')
  const missingTime = (await read(blankSubject)).source
  const fallbackDue = new Date(missingTime.importedAt)
  fallbackDue.setUTCFullYear(fallbackDue.getUTCFullYear() + 1)
  await h.scheduled(fallbackDue.getTime() - 30 * day)
  const fallbackWarning = (await read(blankSubject)).events.find(e => e.action === 'envelope.retention_warned')
  assert.equal(fallbackWarning.detail.endedAt, missingTime.importedAt)
  assert.equal(fallbackWarning.detail.basis, 'terminal time not in the source')
  const laterJournal = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const destination = await harness()
  try {
   const refused = await destination.post('/api/inkwell/archive/restore', { archive, laterJournal }, destination.owner, 400)
   assert.match(refused.value.error, /erasure_epoch/)
   await destination.post('/api/inkwell/archive/restore', { archive: laterJournal })
   assert.equal((await destination.post(previewPath, input)).value.counts.agreements, 0, 'post-erasure restore preserves re-import fences')
  } finally { await destination.close() }
 } finally { await h.close() }
})
