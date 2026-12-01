import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { harness } from './harness.mjs'

const fields = [
  { id: 'client', label: 'Client signature', type: 'signature', signer: 0, page: 0, x: .1, y: .4, width: .6, height: .08 },
  { id: 'company', label: 'Company signature', type: 'signature', signer: 1, page: 1, x: .1, y: .4, width: .6, height: .08 },
  { id: 'date', label: 'Effective date', type: 'date', signer: 1, page: 1, x: .1, y: .6, width: .6, height: .08 },
]
const signers = [
  { name: 'Mara Quinn', email: 'mara@clients.example', order: 1 },
  { name: 'Nora Reed', email: 'nora@harbour.example', order: 2 },
]
const entity = 'Harbour Services Ltd'
const base = { title: 'Services agreement', filename: 'services.pdf', fields }
const roles = [{ role: 'Client representative', order: 1 }, { role: 'Company representative', order: 2 }]
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function pdf(secondPage) {
  const document = await PDFDocument.create()
  const font = await document.embedFont(StandardFonts.Helvetica)
  for (const line of ['Services agreement for Harbour', secondPage]) {
    document.addPage([612, 792]).drawText(line, { x: 60, y: 720, font })
  }
  return Buffer.from(await document.save())
}

async function fixture(t, options) {
  const h = await harness(options)
  t.after(() => h.close())
  const approved = await pdf('Payment due within thirty days.')
  const template = (await h.command('template.save', { ...base, roles, pdfBase64: approved.toString('base64') })).result.id
  const read = async (id, instance = h) => (await instance.send('/api/inkwell/envelopes/' + id, undefined, instance.owner)).value.envelope
  const prepare = async (bytes = approved, cookie = h.owner) => (await h.command('envelope.prepare', {
    ...base, signers, pdfBase64: bytes.toString('base64'),
  }, cookie)).result.id
  const pin = async (id, extra = {}, cookie = h.owner, status = 200) => h.command('envelope.pin_revision', {
    id, version: (await read(id)).version, templateId: template, templateVersion: 1, entity,
    recipients: signers.map(({ name, email }) => ({ name, email })), confirmed: true, ...extra,
  }, cookie, status)
  return { h, template, approved, read, prepare, pin }
}

async function signingSession(h, email) {
  const message = await h.mail(email, 'Please sign:')
  const link = new URL(message.text.match(/https?:\/\/[^\s]+\/sign\/[^\s]+/)[0])
  const path = '/api' + link.pathname
  await h.post(path + '/code', {}, '')
  const code = (await h.mail(email, 'verification code')).text.match(/\b\d{6}\b/)[0]
  const { cookie } = await h.post(path + '/verify', { code }, '')
  await h.agree(path, cookie)
  return (values, status = 200, commandId = crypto.randomUUID()) => h.post(path + '/sign', { values, consent: true, commandId }, cookie, status)
}

test('AGENT-004: a pinned revision stops changed page two and remains pinned through draft edits and template updates', async t => {
  const { h, template, approved, read, prepare, pin } = await fixture(t)
  const changed = await pdf('Payment due within five days.')
  const id = await prepare()
  const originalVersion = (await read(id)).version
  await pin(id, {}, '', 401)
  await pin(id, { version: originalVersion - 1 }, h.owner, 409)
  await pin(id, { templateVersion: 2 }, h.owner, 409)
  await pin(id, { confirmed: false }, h.owner, 400)
  await pin(id)
  await h.command('envelope.update', { ...base, id, signers, pdfBase64: changed.toString('base64') })
  const blocked = await h.command('envelope.approve', { id, eligible: true }, h.owner, 409)
  assert.match(JSON.stringify(blocked), /Page 2 differs.*five days/)
  assert.equal((await read(id)).status, 'prepared')
  assert.equal(await h.mail(signers[0].email, 'Please sign:'), undefined)
  assert.equal(await h.db.prepare('SELECT 1 FROM iw_signers WHERE envelope_id=?').bind(id).first(), null)

  await h.command('template.update', { ...base, id: template, roles, pdfBase64: changed.toString('base64') })
  assert.match(JSON.stringify(await h.command('envelope.approve', { id, eligible: true }, h.owner, 409)), /Page 2 differs/)
  await h.command('envelope.update', { ...base, id, signers, pdfBase64: approved.toString('base64') })
  await h.command('envelope.approve', { id, eligible: true })
  assert.equal((await read(id)).events.find(event => event.action === 'envelope.revision_pinned').detail.template.version, 1)
  assert.ok(await h.mail(signers[0].email, 'Please sign:'))

  const outsider = await h.invite('another.sender@harbour.example', 'member')
  const operatorId = (await h.send('/api/inkwell', undefined, outsider)).value.actor.id
  await h.command('member.role', { operatorId, role: 'sender' })
  await pin(await prepare(approved, outsider), { templateVersion: 2 }, outsider, 404)
})

test('AGENT-004: an unauthorized replacement holds handoff and filing while the executed record survives archive restore', async t => {
  const { h, template, read, pin } = await fixture(t, { bindings: { BOX_ACCESS_TOKEN: 'fixture-only' } })
  const id = (await h.command('template.use', { id: template, recipients: signers })).result.id
  await h.post('/api/inkwell/filing', {
    commandId: crypto.randomUUID(), templateId: template, provider: 'box', folder: '123456',
    enabled: true, consent: true, expectedVersion: 0,
  })
  await pin(id)
  await h.command('envelope.approve', { id, eligible: true })
  await (await signingSession(h, signers[0].email))({ client: signers[0].name })
  const replacement = { name: 'Robin Stone', email: 'robin@harbour.example', order: 2 }
  await h.command('envelope.correct', { id, signers: [signers[0], replacement] })
  const sign = await signingSession(h, replacement.email)
  await sign({ company: replacement.name }, 400)
  await sign({ company: replacement.name, date: '2026-02-30' }, 400)
  const values = { company: replacement.name, date: '2026-12-01' }
  const commandId = crypto.randomUUID()
  await sign(values, 200, commandId)
  await sign(values, 200, commandId)

  const completed = await read(id)
  const holds = completed.events.filter(event => event.action === 'envelope.handoff_held')
  assert.equal(completed.status, 'completed')
  assert.equal(completed.signers[1].email, replacement.email)
  assert.equal(holds.length, 1)
  assert.match(holds[0].detail.reason, /Company representative.*Harbour Services Ltd/)
  const root = '/api/inkwell/envelopes/' + id
  const artifact = async (name, instance = h) => instance.send(root + '/artifacts/' + name, undefined, instance.owner)
  assert.equal(hash((await artifact('signed')).bytes), completed.signedSha256)
  assert.equal(hash((await artifact('certificate')).bytes), completed.certificateSha256)
  assert.equal((await artifact('handoff')).status, 409)
  assert.equal((await h.send(root + '/verify', undefined, h.owner)).value.ok, true)
  assert.equal(await h.db.prepare('SELECT 1 FROM iw_filing_jobs WHERE envelope_id=?').bind(id).first(), null)

  const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const restored = await harness()
  t.after(() => restored.close())
  await restored.post('/api/inkwell/archive/restore', { archive })
  assert.deepEqual((await read(id, restored)).events, completed.events)
  assert.equal(hash((await artifact('signed', restored)).bytes), completed.signedSha256)
  assert.equal((await artifact('handoff', restored)).status, 409)
})

test('AGENT-004: scheduled release rechecks the pin and a matching completion permits handoff', async t => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  const { h, read, prepare, pin } = await fixture(t, { now })
  const held = await prepare()
  await pin(held)
  const sendAt = { at: '2026-12-01T08:00', timeZone: 'America/New_York' }
  await h.command('envelope.approve', { id: held, eligible: true, sendAt })

  // Simulate a persisted definition change after confirmation to exercise the release-time check.
  const changed = await read(held)
  changed.signers[0].email = 'different@clients.example'
  await h.db.prepare("UPDATE iw_envelopes SET data=json_set(data,'$.signers[0].email',?) WHERE id=?")
    .bind(changed.signers[0].email, held).run()
  const at = now + 3600_000
  h.advanceTo(at)
  await h.scheduled(at)
  const heldRecord = await read(held)
  assert.equal(heldRecord.status, 'prepared')
  assert.match(heldRecord.events.findLast(event => event.action === 'envelope.send_held').detail.verificationIssue, /approved roster/)
  assert.equal(await h.mail(changed.signers[0].email, 'Please sign:'), undefined)
  assert.doesNotMatch((await h.mail('owner@harbour.example', 'Sending held:')).text, /Harbour Services Ltd|Client representative/)

  const id = await prepare()
  await pin(id)
  await h.command('envelope.approve', { id, eligible: true, sendAt: { ...sendAt, at: '2026-12-01T09:00' } })
  h.advanceTo(at + 3600_000)
  await h.scheduled(at + 3600_000)
  await (await signingSession(h, signers[0].email))({ client: signers[0].name })
  await (await signingSession(h, signers[1].email))({ company: signers[1].name, date: '2026-12-01' })
  const completed = await read(id)
  assert.equal(completed.status, 'completed')
  assert.ok(completed.events.some(event => event.action === 'envelope.revision_verified'))
  assert.equal((await h.send('/api/inkwell/envelopes/' + id + '/artifacts/handoff', undefined, h.owner)).status, 200)
})
