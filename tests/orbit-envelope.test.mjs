import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const base = '/api/inkwell/orbit'
const deal = { id: 'deal-42', title: 'Harbour supply agreement', value_cents: 4_860_025, expected_close_at: '2026-12-07T00:00:00Z' }
const field = (id, type, y) => ({ id, type, label: id, signer: 0, page: 0, x: .1, y, width: .65, height: .04 })

async function orbitFixture() {
  const credential = randomUUID()
  let revoked = false
  const reads = []
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    const fields = (searchParams.get('fields') ?? '').split(',')
    reads.push({ pathname, fields })
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (revoked || req.headers.authorization !== 'Bearer ' + credential) return json(401, { error: 'Credential is invalid' })
    if (req.method !== 'GET' || fields.some(name => !Object.hasOwn(deal, name))) return json(400, { error: 'Invalid request' })
    const selected = { id: deal.id, ...Object.fromEntries(fields.map(name => [name, deal[name]])) }
    if (pathname === '/api/rest/v1/deals') return json(200, { deals: [selected] })
    if (pathname === '/api/rest/v1/deals/' + deal.id) return json(200, { deal: selected })
    return json(403, { error: 'Deal is outside the credential scope' })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    bindings: { ORBIT_ORIGIN: origin, ORBIT_ACCESS_TOKEN: credential },
    networkEdge: request => new URL(request.url).origin === origin
      ? fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), redirect: 'manual' })
      : undefined,
    reads,
    revoke: () => { revoked = true },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

test('INTEG-003: prepare a selected Orbit deal with original sources and locks, refuse revocation, and wait for approval', async t => {
  const orbit = await orbitFixture()
  t.after(orbit.close)
  const h = await harness(orbit)
  t.after(h.close)

  const sender = await h.invite('sender@harbour.example', 'member')
  const viewer = await h.invite('viewer@harbour.example', 'member')
  const senderId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
  await h.command('member.role', { operatorId: senderId, role: 'sender' })
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const templateId = (await h.command('template.save', {
    title: 'Supply agreement', filename: 'supply.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: [{ role: 'Client' }],
    fields: [field('signature', 'signature', .2), field('deal', 'text', .3), field('amount', 'number', .4), field('close', 'date', .5)],
  }, sender)).result.id
  await h.command('account.internal_approval', { rule: { approverEmail: 'owner@harbour.example', threshold: { field: 'amount', above: '10000' } } })
  const recipient = { name: 'Mara Quinn', email: 'mara@clients.example' }
  const payload = {
    commandId: randomUUID(), consent: true, recordId: deal.id, templateId, recipients: [recipient],
    mappings: [{ field: 'deal', property: 'title', readOnly: true }, { field: 'amount', property: 'value_cents', readOnly: true }, { field: 'close', property: 'expected_close_at' }],
  }
  assert.equal((await h.send(base + '/deals')).status, 401)
  assert.equal((await h.send(base + '/deals', undefined, viewer)).status, 403)
  await h.post(base + '/prepare', payload, viewer, 403)
  await h.post(base + '/prepare', { ...payload, consent: false }, sender, 403)
  await h.post(base + '/prepare', { ...payload, send: true }, sender, 400)
  await h.post(base + '/prepare', payload, sender, 403, { origin: 'https://elsewhere.example' })
  assert.equal(orbit.reads.length, 0)
  assert.deepEqual((await h.send(base + '/config', undefined, sender)).value, { configured: true })
  assert.deepEqual((await h.send(base + '/deals', undefined, sender)).value, { deals: [{ id: deal.id, title: deal.title }] })
  await h.post(base + '/prepare', { ...payload, recordId: 'outside-scope' }, sender, 403)
  const { value: { id } } = await h.post(base + '/prepare', payload, sender)
  assert.deepEqual(orbit.reads.at(-1), { pathname: '/api/rest/v1/deals/' + deal.id, fields: ['title', 'value_cents', 'expected_close_at'] })
  const read = async () => (await h.send('/api/inkwell/envelopes/' + id, undefined, sender)).value.envelope
  const draft = await read()
  assert.equal(draft.createdBy, senderId)
  assert.equal(draft.status, 'prepared')
  assert.deepEqual(draft.fields.filter(f => f.prefill).map(f => [f.id, f.prefill.value, f.prefill.source, f.readOnly ?? false]), [
    ['deal', deal.title, 'Orbit deal deal-42.title', true],
    ['amount', '48600.25', 'Orbit deal deal-42.value_cents', true],
    ['close', '2026-12-07', 'Orbit deal deal-42.expected_close_at', false],
  ])
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)
  assert.equal((await h.post(base + '/prepare', payload, sender)).value.id, id)

  orbit.revoke()
  assert.equal((await h.send(base + '/deals', undefined, sender)).status, 403)
  await h.post(base + '/prepare', { ...payload, commandId: randomUUID() }, sender, 403)
  const { value: { envelopes } } = await h.send('/api/inkwell/envelopes?status=draft', undefined, sender)
  assert.deepEqual(envelopes.map(envelope => envelope.id), [id])
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)

  await h.command('envelope.approve', { id, eligible: true }, sender)
  assert.equal((await read()).internalApproval.state, 'pending')
  assert.equal(await h.mail(recipient.email, 'Please sign:'), undefined)
  await h.command('envelope.internal_decide', { id, decision: 'approve' })
  assert.equal((await read()).status, 'awaiting_signature')
  assert.ok(await h.mail(recipient.email, 'Please sign:'))
})
