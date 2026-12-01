import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const activityPath = '/api/inkwell/onboarding-tasks'

async function fixture(h, count = 1) {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const roles = Array.from({ length: count }, (_, i) => ({ role: `Client ${i + 1}`, order: i + 1 }))
  const fields = roles.map((_, i) => ({ id: `sig-${i}`, label: 'Signature', type: 'signature', signer: i, page: 0, x: .1, y: .5, width: .4, height: .06 }))
  const title = 'Harbour onboarding agreement'
  const { id } = (await h.command('template.save', { title, filename: 'agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'), roles, fields })).result
  const rulePath = `/api/inkwell/templates/${id}/onboarding-rule`
  const save = (input, cookie = h.owner, status = 200, headers) => h.post(rulePath, { commandId: crypto.randomUUID(), ...input }, cookie, status, headers)
  const list = async (cookie = h.owner) => (await h.post(activityPath, undefined, cookie)).value.receipts
  const assignee = await h.invite('jamal@harbour.example', 'member')
  const assigneeId = (await h.post('/api/inkwell', undefined, assignee)).value.actor.id
  await h.command('member.role', { operatorId: assigneeId, role: 'sender' })
  const inputs = { enabled: true, title: 'Schedule the kickoff', assigneeId, dueDays: 7 }
  async function send(scenario) {
    const recipients = roles.map((_, i) => ({ name: `Client ${i + 1}`, email: `${scenario}-${i}@client.example` }))
    const envelope = (await h.command('template.use', { id, recipients })).result.id
    await h.command('envelope.approve', { id: envelope, eligible: true })
    return {
      envelope,
      async signer(i = 0) {
        const person = recipients[i]
        const invitation = await h.mail(person.email, 'Please sign:')
        const path = '/api' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
        await h.post(path + '/code', {}, '')
        const code = (await h.mail(person.email, 'Your Inkwell verification code')).text.match(/\b\d{6}\b/)[0]
        const cookie = (await h.post(path + '/verify', { code }, '')).cookie
        await h.agree(path, cookie)
        const body = { commandId: crypto.randomUUID(), consent: true, values: { [fields[i].id]: person.name } }
        return { cookie, body, sign: (input = body, session = cookie, status = 200) => h.post(path + '/sign', input, session, status) }
      },
    }
  }
  return { title, rulePath, save, list, assignee, inputs, send }
}

test('AGENT-005: only the owner authorizes an onboarding task, and verified final signing and replay produce exactly one task and receipt', async () => {
  const h = await harness({ now: Date.parse('2026-12-04T23:30:00Z') })
  try {
    const f = await fixture(h, 2)
    const admin = await h.invite('admin@harbour.example', 'admin')
    const outsider = await h.invite('unassigned@harbour.example', 'member')
    const initial = { ...f.inputs, revision: null }
    for (const [cookie, status] of [['', 401], [admin, 403], [f.assignee, 403]]) {
      await h.post(f.rulePath, undefined, cookie, status)
      await f.save(initial, cookie, status)
    }
    await f.save(initial, h.owner, 403, { origin: 'https://elsewhere.example' })
    await f.save({ ...initial, assigneeId: 'outside-the-workspace' }, h.owner, 404)
    await f.save({ ...initial, dueDays: 0 }, h.owner, 400)
    assert.equal((await h.post(f.rulePath)).value.rule, null)
    const active = (await f.save(initial)).value
    assert.deepEqual((await h.post(f.rulePath)).value.rule, active)
    const sent = await f.send('assigned')
    const first = await sent.signer()
    await first.sign(first.body, '', 401)
    assert.deepEqual(await f.list(), [])
    assert.equal((await first.sign()).value.result.status, 'awaiting_signature')
    assert.deepEqual(await f.list(), [], 'a partial signature creates no task')
    h.advanceTo(Date.parse('2026-12-05T00:30:00Z'))
    const last = await sent.signer(1)
    const completion = (await last.sign()).value.result
    assert.equal(completion.status, 'completed')
    assert.deepEqual((await last.sign()).value.result, completion)
    await last.sign({ ...last.body, commandId: crypto.randomUUID() }, last.cookie, 409)
    const ownerReceipts = await f.list()
    assert.equal(ownerReceipts.length, 1, 'replay leaves one receipt and one assignment')
    const [receipt] = ownerReceipts
    const signing = (await h.post(`/api/inkwell/envelopes/${sent.envelope}`)).value.envelope
    assert.equal(receipt.signedSha256, signing.signedSha256)
    assert.equal(receipt.at, signing.events.find(e => e.action === 'envelope.completed').at)
    assert.deepEqual(receipt, {
      id: receipt.id, state: 'assigned', at: '2026-12-05T00:30:00.000Z', envelopeId: sent.envelope, envelopeTitle: f.title,
      signedSha256: signing.signedSha256, taskTitle: f.inputs.title, assigneeName: 'jamal', dueDate: '2026-12-12',
    })
    assert.deepEqual(await f.list(f.assignee), [{ ...receipt, envelopeId: null, envelopeTitle: null, signedSha256: null }], 'assigning work preserves envelope access')
    assert.deepEqual(await f.list(outsider), [])
    await h.post(activityPath, undefined, '', 401)
    await h.post(activityPath, undefined, last.cookie, 401)
    await h.command('envelope.share', { id: sent.envelope, email: 'jamal@harbour.example', access: 'view' })
    assert.deepEqual(await f.list(f.assignee), [receipt], 'a live share permits the source link')
    await h.post('/api/inkwell/erase', { id: sent.envelope, confirmation: 'ERASE' })
    assert.deepEqual(await f.list(), [], 'erasure removes the assignment and its receipt')
  } finally { await h.close() }
})

test('AGENT-005: revoking an in-flight rule leaves a visible refusal and creates no task, even after enabling a replacement', async () => {
  const h = await harness()
  try {
    const f = await fixture(h)
    const prior = await f.send('no-grant')
    const active = (await f.save({ ...f.inputs, revision: null })).value
    const revoked = await f.send('revoked')
    const signer = await revoked.signer()
    const off = { commandId: crypto.randomUUID(), revision: active.revision, enabled: false }
    const disabled = (await h.post(f.rulePath, off)).value
    assert.equal(disabled.enabled, 0)
    await f.save({ ...f.inputs, revision: active.revision }, h.owner, 409)
    const replacement = (await f.save({ ...f.inputs, revision: disabled.revision })).value
    assert.deepEqual((await h.post(f.rulePath, off)).value, disabled, 'replaying the revocation does not revoke a later rule')
    assert.deepEqual((await h.post(f.rulePath)).value.rule, replacement)

    assert.equal((await signer.sign()).value.result.status, 'completed')
    await signer.sign()
    await (await prior.signer()).sign()
    const [receipt, ...others] = await f.list()
    assert.deepEqual(others, [], 'enabling a rule does not apply it to a previously sent envelope')
    assert.equal(receipt.envelopeId, revoked.envelope)
    assert.equal(receipt.state, 'rule_revoked')
    assert.equal(receipt.taskTitle, null)
    assert.equal(receipt.assigneeName, null)
    assert.equal(receipt.dueDate, null)
    assert.deepEqual(await f.list(f.assignee), [])

    const inactive = await f.send('inactive')
    await h.post('/auth/operator/status', { operatorId: f.inputs.assigneeId, status: 'inactive' })
    await (await inactive.signer()).sign()
    const refused = (await f.list()).find(row => row.envelopeId === inactive.envelope)
    assert.equal(refused.state, 'member_inactive')
    assert.equal(refused.taskTitle, null)
  } finally { await h.close() }
})
