import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'
import { deal, orbitFixture } from './orbit-edge.mjs'

const base = '/api/inkwell/orbit'
const field = (id, type, y) => ({ id, type, label: id, signer: 0, page: 0, x: .1, y, width: .65, height: .04 })

test('INTEG-003: prepare a selected Orbit deal with original sources and locks, refuse revocation, and wait for approval', async t => {
  const orbit = await orbitFixture()
  t.after(orbit.close)
  const h = await harness(orbit)
  t.after(h.close)

  const sender = await h.invite('sender@harbour.example', 'member')
  const viewer = await h.invite('viewer@harbour.example', 'member')
  const otherSender = await h.invite('other@harbour.example', 'member')
  const senderId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
  const otherId = (await h.send('/api/inkwell', undefined, otherSender)).value.actor.id
  await h.command('member.role', { operatorId: senderId, role: 'sender' })
  await h.command('member.role', { operatorId: otherId, role: 'sender' })
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const definition = {
    title: 'Supply agreement', filename: 'supply.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: [{ role: 'Client' }],
    fields: [field('signature', 'signature', .2), field('deal', 'text', .3), field('amount', 'number', .4), field('close', 'date', .5),
      { ...field('reference', 'text', .6), name: 'deal', prefill: { value: 'Unchanged', source: 'Template default' } },
      { ...field('products', 'checkbox_group', .7), options: deal.products }],
  }
  const { id: templateId, version: templateVersion } = (await h.command('template.save', definition, sender)).result
  await h.command('account.internal_approval', { rule: { approverEmail: 'owner@harbour.example', threshold: { field: 'amount', above: '10000' } } })
  const recipient = { name: 'Mara Quinn', email: 'mara@clients.example' }
  const payload = {
    commandId: randomUUID(), consent: true, recordId: deal.id, templateId, templateVersion, recipients: [recipient],
    mappings: [{ field: 'deal', property: 'title', readOnly: true }, { field: 'amount', property: 'value_cents' },
      { field: 'close', property: 'expected_close_at', readOnly: false }, { field: 'products', property: 'products' }],
  }
  assert.equal((await h.send(base + '/deals')).status, 401)
  assert.equal((await h.send(base + '/deals', undefined, viewer)).status, 403)
  await h.post(base + '/prepare', payload, viewer, 403)
  await h.post(base + '/prepare', { ...payload, consent: false }, sender, 403)
  await h.post(base + '/prepare', { ...payload, send: true }, sender, 400)
  await h.post(base + '/prepare', payload, sender, 403, { origin: 'https://elsewhere.example' })
  await h.post(base + '/prepare', payload, otherSender, 404)
  const updated = (await h.command('template.update', { ...definition, id: templateId, roles: [{ role: 'Customer' }] }, sender)).result
  const stale = await h.post(base + '/prepare', payload, sender, 409)
  assert.match(stale.value.error, /template changed/)
  assert.equal(orbit.reads.length, 0)
  assert.deepEqual((await h.send(base + '/config', undefined, sender)).value, { configured: true })
  assert.deepEqual((await h.send(base + '/deals', undefined, sender)).value, { deals: [{ id: deal.id, title: deal.title }] })
  const current = { ...payload, templateVersion: updated.version }
  await h.post(base + '/prepare', { ...current, recordId: 'outside-scope' }, sender, 403)
  const { value: { id } } = await h.post(base + '/prepare', current, sender)
  assert.deepEqual(orbit.reads.at(-1), { pathname: '/api/rest/v1/deals/' + deal.id, fields: ['title', 'value_cents', 'expected_close_at', 'products'] })
  const read = async () => (await h.send('/api/inkwell/envelopes/' + id, undefined, sender)).value.envelope
  const draft = await read()
  assert.equal(draft.createdBy, senderId)
  assert.equal(draft.status, 'prepared')
  assert.equal(draft.template.version, updated.version)
  assert.equal(draft.events.find(event => event.action === 'orbit.record_prepared').detail.origin, orbit.bindings.ORBIT_ORIGIN)
  assert.deepEqual(draft.fields.filter(f => f.prefill).map(f => [f.id, f.prefill.value, f.prefill.source, f.readOnly ?? false]), [
    ['deal', deal.title, 'Orbit deal deal-42.title', true],
    ['amount', '48600.25', 'Orbit deal deal-42.value_cents', true],
    ['close', '2026-12-07', 'Orbit deal deal-42.expected_close_at', false],
    ['reference', 'Unchanged', 'Template default', false],
    ['products', JSON.stringify(deal.products), 'Orbit deal deal-42.products', true],
  ])
  assert.equal((await h.send('/api/inkwell/envelopes/' + id, undefined, otherSender)).status, 403)
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)
  assert.equal((await h.post(base + '/prepare', current, sender)).value.id, id)

  orbit.revoke()
  assert.equal((await h.send(base + '/deals', undefined, sender)).status, 403)
  await h.post(base + '/prepare', { ...current, commandId: randomUUID() }, sender, 403)
  const { value: { envelopes } } = await h.send('/api/inkwell/envelopes?status=draft', undefined, sender)
  assert.deepEqual(envelopes.map(envelope => envelope.id), [id])
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)

  await h.command('envelope.approve', { id, eligible: true }, sender)
  assert.equal((await read()).internalApproval.state, 'pending')
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)
  await h.command('envelope.internal_decide', { id, decision: 'approve' })
  assert.equal((await read()).status, 'awaiting_signature')
  const invitation = await h.mail(recipient.email, 'Please sign:')
  assert.ok(invitation)
  const path = '/api' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
  await h.post(path + '/code', {}, '')
  const code = (await h.mail(recipient.email, 'verification code')).text.match(/\b\d{6}\b/)[0]
  const { cookie } = await h.post(path + '/verify', { code }, '')
  await h.agree(path, cookie)
  const changed = await h.post(path + '/progress', { values: { amount: '1.00' } }, cookie, 400)
  assert.match(changed.value.error, /read-only/)
  const view = (await h.send(path, undefined, cookie)).value
  assert.deepEqual(view.fields.find(field => field.id === 'products').prefill, draft.fields.find(field => field.id === 'products').prefill)

  const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
  const fresh = await harness()
  t.after(fresh.close)
  await fresh.post('/api/inkwell/archive/restore', { archive })
  const restored = (await fresh.send('/api/inkwell/envelopes/' + id, undefined, fresh.owner)).value.envelope
  assert.deepEqual(restored.fields, draft.fields)
  assert.deepEqual(restored.events.find(event => event.action === 'orbit.record_prepared'), draft.events.find(event => event.action === 'orbit.record_prepared'))
  assert.deepEqual((await fresh.send(base + '/config', undefined, fresh.owner)).value, { configured: false })
})
