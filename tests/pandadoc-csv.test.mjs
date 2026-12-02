import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { harness } from './harness.mjs'

const door = '/api/inkwell/import'
const pandaDoc = `${door}/pandadoc`
const fixture = () => readFile(new URL('fixtures/pandadoc/document-analytics.csv', import.meta.url), 'utf8')
const library = async h => (await h.send(`${door}/records`, undefined, h.owner)).value.records

async function importCsv(h, csv, fingerprint) {
  let { job } = (await h.post(`${pandaDoc}/apply`, { csv, fingerprint })).value
  while (job.checkpoint < job.total && ['queued', 'applying'].includes(job.state)) {
    const checkpoint = job.checkpoint
    ;({ job } = (await h.post(`${door}/resume`, { id: job.id })).value)
    assert.ok(job.checkpoint > checkpoint, 'resume advances the durable job')
  }
  assert.equal(job.state, 'completed')
  return job
}

test('PandaDoc full analytics CSV previews and imports private history with row diagnostics and stable document identity', async () => {
  const h = await harness()
  try {
    const csv = '\uFEFF' + (await fixture()).replaceAll('\n', '\r\n')
    const admin = await h.invite('panda-admin@example.test', 'admin')
    const member = await h.invite('anne@example.test', 'member')
    await h.post(`${pandaDoc}/preview`, { csv }, '', 401)
    await h.post(`${pandaDoc}/preview`, { csv }, member, 403)
    await h.post(`${pandaDoc}/preview`, { csv }, h.owner, 403, { origin: 'https://other.example.test' })
    await h.post(`${pandaDoc}/preview`, { csv: 'Name,Email\nAlex,alex@example.test' }, h.owner, 400)
    const header = 'Workspace,Document name,Document status,Document URL,Shared folder,Empty column'
    const documentUrl = 'https://app.pandadoc.com/a/#/documents/SampleDocument001'
    const extra = await h.post(`${pandaDoc}/preview`, { csv: `${header}\nPeople,NDA,Completed,${documentUrl},Archive,` })
    assert.deepEqual(extra.value.unmappedColumns, ['Shared folder'])
    await h.post(`${pandaDoc}/preview`, { csv: `${header}\nPeople,"NDA"unquoted,Completed,${documentUrl},Archive,` }, h.owner, 400)
    const { value: preview } = await h.post(`${pandaDoc}/preview`, { csv })
    assert.equal(preview.counts.mapped, 13)
    assert.equal(preview.counts.duplicates, 1)
    assert.equal(preview.counts.rejected, 2)
    for (const [code, row] of [['PANDADOC_DATE', 10], ['DUPLICATE_SOURCE', 15], ['PANDADOC_CONFLICTING_ROW', 16], ['REJECTED', 17], ['REJECTED', 18]]) {
      assert.ok(preview.diagnostics.some(d => d.code === code && d.location.row === row), `${code} on CSV record ${row}`)
    }
    assert.deepEqual(await library(h), [])
    assert.deepEqual((await h.send(`${door}/jobs`, undefined, h.owner)).value.jobs, [])
    await h.post(`${pandaDoc}/apply`, { csv: csv.replace('Harbour West renewal', 'Changed title'), fingerprint: preview.fingerprint }, h.owner, 409)
    await h.post(`${pandaDoc}/apply`, { csv, fingerprint: preview.fingerprint }, admin, 403)

    const first = await importCsv(h, csv, preview.fingerprint)
    assert.equal(first.namespace, 'pandadoc-document-analytics-csv')
    const repeated = await importCsv(h, csv, preview.fingerprint)
    assert.equal(repeated.id, first.id)
    const exportAgain = csv.replaceAll('\r\n', '\n').replace(/^\uFEFF/, '')
    // The quoted multiline field changes its bytes, so keep its cell value
    // identical while varying only the CSV record terminators.
    const overlap = exportAgain.replace('Enrollment packet\nOctober cohort', 'Enrollment packet\r\nOctober cohort')
    const overlapPreview = (await h.post(`${pandaDoc}/preview`, { csv: overlap })).value
    const second = await importCsv(h, overlap, overlapPreview.fingerprint)
    assert.notEqual(second.id, first.id)
    const records = await library(h)
    assert.equal(records.length, 13)
    const services = records.find(record => record.sourceId === 'HarbourServices2026A1')
    assert.equal(services.title, 'Harbour, "R&D" — Services')
    assert.equal(services.provider, 'pandadoc')
    assert.equal(services.completedAt, '2026-10-01T12:30:00.000Z')
    assert.equal(services.pandadoc.workspace, 'Operations, Central')
    assert.equal(services.pandadoc.creatorEmail, 'anne@example.test')
    assert.equal(services.pandadoc.templateName, 'Services Agreement')
    assert.equal(services.pandadoc.recipients, 'Núria Pérez <nuria@example.test> ✅; Zoë Chen <zoe@example.test> ✅')
    assert.equal(services.pandadoc.dates.created, '2026-10-01T09:30:00.000Z')
    assert.equal(services.pandadoc.report['template folder'], 'Reusable agreements')
    assert.equal(services.pandadoc.report.total, '4,250.00')
    assert.deepEqual(services.artifacts, [])
    assert.equal(records.find(r => r.title === 'Onboarding acknowledgment').completedAt, undefined)
    assert.equal(records.find(r => r.title === 'Onboarding acknowledgment').pandadoc.report['completed date (utc+0)'], '2026-02-30 11:05:00')
    assert.equal(records.find(r => r.title === 'Employment offer').pandadoc.recipients, '')
    assert.ok(records.some(r => r.title === 'Enrollment packet\r\nOctober cohort'))
    assert.deepEqual((await h.send('/api/inkwell/envelopes', undefined, h.owner)).value.envelopes, [])
    assert.equal((await h.send(`${door}/records/${services.id}/artifacts/certificate`, undefined, h.owner)).status, 404)
    for (const cookie of [admin, member]) {
      assert.equal((await h.send(`${door}/records`, undefined, cookie)).status, 403)
      assert.equal((await h.send(`${door}/jobs`, undefined, cookie)).status, 403)
      await h.post(`${door}/resume`, { id: first.id }, cookie, 403)
    }
    await h.post(`${door}/hold`, { id: services.id, reason: 'Preserve private archive' }, admin, 404)
    await h.post(`${door}/hold`, { id: services.id, reason: 'Preserve private archive' })
    await h.post(`${door}/erase`, { id: services.id, confirmation: 'ERASE' }, h.owner, 409)
    await h.post(`${door}/lift-hold`, { id: services.id })
    await h.post(`${door}/erase`, { id: services.id, confirmation: 'ERASE' })
    assert.equal((await library(h)).length, 12)
  } finally { await h.close() }
})

test('PandaDoc imports and jobs are isolated by company installation', async () => {
  const left = await harness()
  try {
    const right = await harness({ bindings: { OWNER_EMAIL: 'owner@other-company.example.test' } })
    try {
      const csv = await fixture()
      const firstPreview = (await left.post(`${pandaDoc}/preview`, { csv })).value
      const first = await importCsv(left, csv, firstPreview.fingerprint)
      assert.deepEqual(await library(right), [])
      assert.equal((await right.send(`${door}/records`, undefined, left.owner)).status, 401)
      await right.post(`${door}/resume`, { id: first.id }, right.owner, 404)
      const otherCsv = csv.replaceAll('Operations, Central', 'Operations, West').replaceAll(' — Services', ' — West Services')
      const otherPreview = (await right.post(`${pandaDoc}/preview`, { csv: otherCsv })).value
      await importCsv(right, otherCsv, otherPreview.fingerprint)
      const document = async h => (await library(h)).find(r => r.sourceId === 'HarbourServices2026A1')
      assert.equal((await document(left)).title, 'Harbour, "R&D" — Services')
      assert.equal((await document(right)).title, 'Harbour, "R&D" — West Services')
    } finally { await right.close() }
  } finally { await left.close() }
})
