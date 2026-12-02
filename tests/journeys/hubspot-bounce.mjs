import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { hubspotEdge } from '../hubspot-edge.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const accountId = '7249'
const edge = hubspotEdge()
const typo = 'mellis@brightwatermed.test'
const corrected = 'mellis@brightwatermed.example'
const unrelated = 'mellis@harbour.example'
edge.contacts.set('101', { firstname: 'Mark', lastname: 'Ellis', email: typo, company: 'Brightwater Medical' })
edge.contacts.set('102', { firstname: 'Mark', lastname: 'Ellis', email: unrelated, company: 'Harbour Studio' })
edge.deals.set('902', { dealname: 'Harbour agreement' })

const app = await startInkwellWithMail({
  bindings: { HUBSPOT_ACCOUNT_ID: accountId, HUBSPOT_ACCESS_TOKEN: 'synthetic-inkwell-1' }, networkEdge: edge.networkEdge,
})
try {
  const post = async (path, body) => (await app.call('/api/inkwell/' + path, { body, cookie: app.owner })).value
  async function sync() {
    const auth = await post('hubspot/sync', { operation: 'authorize', consent: true, definition: {
      accountId, scope: { kind: 'all' }, properties: ['firstname', 'lastname', 'email'],
      mappings: { name: 'full_name', email: 'email' }, destination: 'shared_contacts', updateBehavior: 'preserve_local_edits', cadence: 'once',
    } })
    let run = await post('hubspot/sync', { operation: 'start', authorizationId: auth.id, requestId: crypto.randomUUID() })
    while (run.status === 'ready') run = await post('hubspot/sync', { operation: 'continue', runId: run.id })
    assert.equal(run.status, 'completed')
    assert.equal(run.records, 2)
  }
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const template = async (title, roles) => app.command('template.save', {
    title, filename: 'agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: roles.map((role, i) => ({ role, order: i + 1 })),
    fields: roles.map((_, signer) => ({ id: 'sig' + signer, type: 'signature', label: 'Signature', signer, page: 0,
      x: .1, y: .3 + signer * .2, width: .4, height: .07 })),
  })
  const prepare = (templateId, recordId, contactId, recipients) => post('hubspot/prepare', {
    commandId: crypto.randomUUID(), consent: true, templateId, recordType: 'deals', recordId, contactId, recipients,
  })

  await sync()
  await prepare((await template('Harbour agreement', ['Client'])).id, '902', '102')
  const title = 'Brightwater service agreement'
  const amy = { name: 'Amy Chen', email: 'achen@brightwatermed.example' }
  const { id } = await prepare((await template(title, ['Medical director', 'Client'])).id, '901', '101',
    [amy, { name: 'Mark Ellis', email: typo }])
  const envelope = async () => (await app.call('/api/inkwell/envelopes/' + id, { cookie: app.owner })).value.envelope
  await app.command('envelope.approve', { id, eligible: true })
  const first = await app.verify(amy.email)
  await app.call(first.path + '/sign', { cookie: first.cookie, body: { values: { sig0: amy.name }, consent: true, commandId: crypto.randomUUID() } })
  const signed = (await envelope()).signers[0]
  assert.ok(signed.signedAt)
  const invitation = app.mail(typo, 'Please sign:')
  const oldPath = '/api' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
  await app.deliver(invitation, 'email.bounced', Date.now())
  await app.command('envelope.followup', { id, enabled: true })
  const states = async () => (await app.call(`/api/inkwell/envelopes/${id}/followup`, { cookie: app.owner })).value.states
  await app.scheduled(Date.now())
  assert.equal((await states())[1].proposal, undefined, 'the other deal has the only different address for Mark')

  edge.contacts.get('101').email = corrected
  await sync()
  const reads = edge.calls().length
  await app.scheduled(Date.now())
  assert.equal(edge.calls().length, reads, 'follow-up reads the synced contact locally')
  const context = await app.browser.newContext()
  await context.addCookies([app.ownerCookie()])
  const page = await context.newPage()
  await page.goto(app.origin + '/app')
  await page.getByRole('row', { name: new RegExp(title) }).click()
  const detail = page.getByRole('region', { name: title, exact: true })
  const form = detail.locator('form').filter({ has: page.getByRole('button', { name: 'Correct and resend' }) })
  await expect(form.getByLabel('Corrected email for Mark Ellis')).toHaveValue(corrected)
  await expect(form).toContainText('HubSpot contact 101')
  await expect(form.getByLabel('Corrected email for Mark Ellis')).toBeEditable()
  assert.equal((await envelope()).signers[1].email, typo)
  for (const address of [corrected, unrelated]) assert.equal(app.mail(address, ''), undefined)
  await app.call(oldPath)
  await form.getByRole('button', { name: 'Correct and resend' }).click()
  await expect(form).toHaveCount(0)
  assert.equal(app.sent().filter(message => message.to.includes(corrected) && message.subject.startsWith('Please sign:')).length, 1)
  assert.equal(app.mail(unrelated, ''), undefined)
  await app.call(oldPath, { status: 404 })
  const after = await envelope()
  assert.deepEqual(after.signers[0], signed, 'the first signature and its field values survive correction')
  assert.equal(after.signers[1].email, corrected)
  const second = await app.verify(corrected)
  await app.call(second.path + '/sign', { cookie: second.cookie, body: { values: { sig1: 'Mark Ellis' }, consent: true, commandId: crypto.randomUUID() } })
  assert.equal((await envelope()).status, 'completed')
  console.log('AGENT-003 linked HubSpot bounce correction passed through the envelope page and both signing links.')
} finally {
  await app.close()
}
