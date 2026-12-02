import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { harness } from './harness.mjs'

const prefix = '/api/inkwell/import/'
const fixture = () => readFile(new URL('./fixtures/acrobat-sign/agreements.csv', import.meta.url), 'utf8')
async function library(h, cookie = h.owner) {
 const response = await h.send(prefix + 'records', undefined, cookie)
 assert.equal(response.status, 200)
 return response.value.records
}
async function preview(h, csv) {
 return (await h.post(prefix + 'acrobat/preview', { csv })).value
}
async function apply(h, csv, fingerprint) {
 return (await h.post(prefix + 'acrobat/apply', { csv, fingerprint })).value.job
}

test('Adobe Agreements CSV imports reviewed metadata and recipients without sending mail or duplicating records', async () => {
 const h = await harness()
 try {
  const csv = '\uFEFF' + (await fixture()).replaceAll('\n', '\r\n')
  const another = await h.invite('other@harbour.example', 'admin')
  await h.post(prefix + 'acrobat/preview', { csv }, '', 401)
  await h.post(prefix + 'acrobat/preview', { csv }, another, 403)
  await h.post(prefix + 'acrobat/preview', { csv }, h.owner, 403, { origin: 'https://wrong.example' })
  const plan = await preview(h, csv)
  assert.equal(plan.counts.mapped, 11)
  assert.equal(plan.originalRetained, false)
  assert.deepEqual(plan.diagnostics.map(d => [d.code, d.location?.row]), [
   ['DUPLICATE_RECIPIENT', 3], ['DUPLICATE_RECIPIENT', 3], ['RECIPIENT_SKIPPED', 11],
   ['AGREEMENT_ROW_SKIPPED', 14], ['AGREEMENT_ROW_SKIPPED', 15],
   ['ORIGINAL_UNAVAILABLE', undefined],
  ])
  assert.match(plan.diagnostics[3].message, /Created date/)
  assert.match(plan.diagnostics[4].message, /Agreement Id/)
  assert.deepEqual(await library(h), [])
  assert.deepEqual((await h.send(prefix + 'jobs', undefined, h.owner)).value.jobs, [])
  await h.post(prefix + 'acrobat/apply', { csv: csv.replace('North Pier', 'South Pier'), fingerprint: plan.fingerprint }, h.owner, 409)
  await h.post(prefix + 'acrobat/apply', { csv, fingerprint: plan.fingerprint }, another, 403)
  const mailBefore = h.sent()
  const job = await apply(h, csv, plan.fingerprint)
  assert.deepEqual([job.state, job.checkpoint, job.total], ['applying', 10, 11])
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM ik_originals WHERE job_id=? AND bytes IS NOT NULL').bind(job.id).first()).n, 0)
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM ik_d1_original_chunks WHERE job_id=?').bind(job.id).first()).n, 0)
  await h.db.prepare('DELETE FROM iw_import_retention WHERE job_id=?').bind(job.id).run()
  const resumed = (await h.post(prefix + 'resume', { id: job.id })).value.job
  assert.equal(resumed.state, 'completed')
  const records = await library(h)
  assert.equal(records.length, 11)
  const mapped = records.find(record => record.sourceId === 'CBJCHBAABAAa001')
  assert.equal(mapped.title, 'North Pier, "Phase 2" — travaux')
  assert.deepEqual(mapped.agreement, {
   agreementId: 'CBJCHBAABAAa001', title: mapped.title, status: 'Completed', senderEmail: 'lara@harbour.example',
   createdAt: '2025-11-04T16:45:08.000Z', lastEventAt: '2025-11-05T09:14:21.000Z',
   recipients: [{ email: 'josé@canal.example', name: 'José Álvarez' }, { email: 'mei@canal.example', name: '美 陈' }],
  })
  assert.deepEqual(mapped.artifacts, [])
  assert.ok(records.some(record => record.title === 'Supplier addendum\r\nSchedule B'))
  const active = records.find(record => record.title === 'Winter field services')
  assert.equal(active.agreement.lastEventAt, '2025-11-06T23:03:12.000Z')
  assert.deepEqual(active.signers, [{ email: 'lee@orchard.example', name: '' }])
  assert.deepEqual(records.find(record => record.title === 'Subcontractor safety acknowledgment').signers, [])
  assert.equal(h.sent(), mailBefore)
  assert.deepEqual((await h.send('/api/inkwell/envelopes', undefined, h.owner)).value.envelopes, [])
  assert.equal((await h.send(prefix + 'records', undefined, another)).status, 403)
  assert.equal((await h.send(prefix + 'jobs', undefined, another)).status, 403)
  assert.equal((await h.send(prefix + `records/${mapped.id}/artifacts/signed`, undefined, h.owner)).status, 404)
  assert.equal((await apply(h, csv, (await preview(h, csv)).fingerprint)).id, job.id)
  assert.deepEqual(await library(h), records)

  const noBom = csv.slice(1)
  let overlap = await apply(h, noBom, (await preview(h, noBom)).fingerprint)
  if (overlap.state === 'applying') overlap = (await h.post(prefix + 'resume', { id: overlap.id })).value.job
  assert.equal(overlap.state, 'completed')
  assert.equal((await library(h)).length, 11)
  await h.post(prefix + 'undo', { id: overlap.id })
  assert.equal((await library(h)).length, 11, 'undoing the overlapping export leaves records introduced by the first job')
  await h.post(prefix + 'hold', { id: mapped.id, reason: 'Keep the evidence' }, another)
  await h.post(prefix + 'erase', { id: mapped.id, confirmation: 'ERASE' }, another, 403)
  await h.post(prefix + 'lift-hold', { id: mapped.id }, another)
  const afterHold = await library(h)
  const backup = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const other = await harness({ bindings: { OWNER_EMAIL: 'owner@other.example' } })
  try {
   assert.deepEqual(await library(other), [])
   assert.equal((await other.send(prefix + 'records', undefined, h.owner)).status, 401)
   await other.post(prefix + 'resume', { id: job.id }, other.owner, 404)
   const alternate = csv.replaceAll('CBJCHBAABAAHarbour', 'CBJCHBAABAAOther')
   await other.post(prefix + 'acrobat/apply', { csv: alternate, fingerprint: plan.fingerprint }, other.owner, 409)
   const mixed = csv.replace('CBJCHBAABAAHarbour', 'CBJCHBAABAAOther')
   await other.post(prefix + 'acrobat/preview', { csv: mixed }, other.owner, 400)
   await other.post('/api/inkwell/archive/restore', { archive: backup })
   assert.deepEqual(await library(other), afterHold)
  } finally {
   await other.close()
  }
  const undo = (await h.post(prefix + 'undo', { id: job.id })).value.job
  assert.equal(undo.state, 'undoing')
  const [remaining] = await library(h)
  await h.post(prefix + 'hold', { id: remaining.id, reason: 'Protect the remaining record' }, another)
  await h.post(prefix + 'resume', { id: job.id }, h.owner, 409)
  await h.post(prefix + 'acrobat/apply', { csv, fingerprint: plan.fingerprint }, h.owner, 409)
  assert.deepEqual((await library(h)).map(r => r.id), [remaining.id])
  await h.post(prefix + 'lift-hold', { id: remaining.id }, another)
  assert.equal((await h.post(prefix + 'resume', { id: job.id })).value.job.state, 'undone')
  assert.deepEqual(await library(h), [])
 } finally {
  await h.close()
 }
})

test('Adobe recipient-per-row export groups agreements and reports conflicting or malformed data', async () => {
 const importedAt = Date.parse('2026-08-15T09:00:00Z')
 const h = await harness({ now: importedAt })
 try {
  const csv = [
   'Agreement ID,Agreement Name,Agreement Status,Created Date,Last Event Date,Sender Account,Sender Email,Signer Email,Signer First Name,Signer Last Name',
   'CBJCHBAA9,Contract,Complete,2026-08-02T17:15:45+0000,2026-08-03T17:15:45+0000,CBJCHBAABAAHarbour,hr@harbour.example,mina@cove.example,Mina,Ng',
   'CBJCHBAA9,Contract,Complete,2026-08-02T17:15:45+0000,2026-08-03T17:15:45+0000,CBJCHBAABAAHarbour,hr@harbour.example,alex@cove.example,Alex,',
   'CBJCHBAA8,Old title,Complete,2026-08-01T14:00:01+0000,,CBJCHBAABAAHarbour,hr@harbour.example,,,',
   'CBJCHBAA8,New title,Expired,2026-08-01T14:00:01+0000,,CBJCHBAABAAHarbour,hr@harbour.example,,,',
  ].join('\n')
  const badCsv = await h.post(prefix + 'acrobat/preview', { csv: csv + '\n"unfinished' }, h.owner, 400)
  assert.match(badCsv.value.error, /CSV row 6: invalid quoting/)
  const wrong = await h.post(prefix + 'acrobat/preview', { csv: 'id,title\nab,Contract' }, h.owner, 400)
  assert.match(wrong.value.error, /missing columns/)
  const plan = await preview(h, csv)
  assert.equal(plan.counts.mapped, 1)
  assert.equal(plan.diagnostics[0].code, 'AGREEMENT_CONFLICT')
  const job = await apply(h, csv, plan.fingerprint)
  assert.equal(job.state, 'completed')
  const [record] = await library(h)
  assert.deepEqual(record.signers.map(s => s.email), ['alex@cove.example', 'mina@cove.example'])
  await h.post(prefix + 'hold', { id: record.id, reason: 'Keep the evidence' })
  await h.post(prefix + 'undo', { id: job.id }, h.owner, 409)
  await h.post(prefix + 'erase', { id: record.id, confirmation: 'ERASE' }, h.owner, 409)
  await h.post(prefix + 'lift-hold', { id: record.id })
  await h.post(prefix + 'erase', { id: record.id, confirmation: 'ERASE' })
  assert.deepEqual(await library(h), [])
  const changed = csv.replace('CBJCHBAA8,Old title', 'CBJCHBAA8,An old title')
  await h.post(prefix + 'acrobat/apply', { csv: changed, fingerprint: (await preview(h, changed)).fingerprint }, h.owner, 409)
  assert.deepEqual(await library(h), [])

  const adminEmail = 'retention@harbour.example'
  await h.invite(adminEmail, 'admin')
  const next = csv.replaceAll('CBJCHBAA9', 'CBJCHBAA7') + '\nCBJCHBAA9,Erased private agreement,Complete,,2026-08-03T17:15:45+0000,CBJCHBAABAAHarbour,hr@harbour.example,mina@cove.example,Mina,Ng'
  const nextPlan = await preview(h, next)
  assert.equal(nextPlan.originalRetained, false)
  await apply(h, next, nextPlan.fingerprint)
  const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  assert.doesNotMatch(JSON.stringify(archive), /Erased private agreement|RXJhc2VkIHByaXZhdGUgYWdyZWVtZW50/)
  h.advanceTo(importedAt + 60 * 60_000)
  const reexport = '\uFEFF' + next
  await apply(h, reexport, (await preview(h, reexport)).fingerprint)
  const [imported] = await library(h)
  assert.deepEqual(imported.retentionBasis, { at: '2026-08-15T09:00:00.000Z', label: 'terminal time not in the source' })
  const snapshot = (await h.post('/api/inkwell/exports', { scope: 'selected', ids: ['import:' + imported.id] })).value.id
  assert.equal((await h.send('/api/inkwell/exports/' + snapshot + '/download', undefined, h.owner)).status, 200)
  await h.command('account.retention', { years: 7 })
  const due = Date.parse('2033-08-15T09:00:00Z'), day = 86_400_000
  await h.scheduled(due - 31 * day)
  assert.equal((await library(h))[0].retention, null)
  await h.scheduled(due - 30 * day)
  const warning = await h.mail('owner@harbour.example', 'Will be purged: Contract')
  assert.match(warning.text, /latest import time, 2026-08-15T09:00:00.000Z \(terminal time not in the source\)/)
  assert.equal(await h.mail(adminEmail, 'Will be purged: Contract'), undefined)
  const adminWarning = await h.mail(adminEmail, 'Will be purged: Adobe Acrobat Sign Agreements CSV archive')
  assert.match(adminWarning.text, /2033-08-15T09:00:00.000Z/)
  assert.doesNotMatch(adminWarning.text, /Contract|alex@cove\.example/)
  await h.scheduled(due)
  assert.deepEqual(await library(h), [])
  assert.equal((await h.send('/api/inkwell/exports/' + snapshot + '/download', undefined, h.owner)).status, 410)
 } finally {
  await h.close()
 }
})

test('Preview reports extra Adobe columns and recipient fields outside the mapped history', async () => {
 const h = await harness()
 try {
  const csv = [
   'AGREEMENT ID,Agreement Name,Agreement Status,Created date,Last Event Date,Transaction date,Sender account,Sender email,Signer first name 1,Signer account 1,"Custom, field"',
   'CBJCHBAA,Contract,Complete,2026-08-01T14:00:01+0000,2026-08-03T14:00:01+0000,2026-08-02T14:00:01+0000,CBJCHBAAHarbour,hr@harbour.example,Mina,CBJCHZ,Extra',
  ].join('\r\n')
  const plan = await preview(h, csv)
  assert.equal(plan.counts.mapped, 1)
  assert.equal(plan.originalRetained, true)
  assert.deepEqual(plan.unmappedColumns, ['Signer account 1', 'Custom, field'])
  assert.equal(plan.omittedTransactionDates, 1)
  assert.deepEqual(plan.diagnostics.map(d => d.code), ['RECIPIENT_SKIPPED'])
  await apply(h, csv, plan.fingerprint)
  const [record] = await library(h)
  assert.equal(record.agreement.lastEventAt, '2026-08-03T14:00:01.000Z')
  assert.deepEqual(record.signers, [])
 } finally {
  await h.close()
 }
})
