import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness, testVariants } from './harness.mjs'

const activityPath = '/api/inkwell/onboarding-tasks'

async function fixture(h, count = 1, viewOnly = false) {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const roles = Array.from({ length: count }, (_, i) => ({ role: `Client ${i + 1}`, order: i + 1, ...(viewOnly ? { action: 'needs_to_view' } : {}) }))
  const fields = viewOnly ? [] : roles.map((_, i) => ({ id: `sig-${i}`, label: 'Signature', type: 'signature', signer: i, page: 0, x: .1, y: .5, width: .4, height: .06 }))
  const title = 'Harbour onboarding agreement'
  const { id } = (await h.command('template.save', { title, filename: 'agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'), roles, fields })).result
  const rulePath = `/api/inkwell/templates/${id}/onboarding-rule`
  const save = (input, cookie = h.owner, status = 200, headers) => h.post(rulePath, { commandId: crypto.randomUUID(), ...input }, cookie, status, headers)
  const list = async (cookie = h.owner) => (await h.post(activityPath, undefined, cookie)).value.receipts
  const assignee = await h.invite('jamal@harbour.example', 'member')
  const assigneeId = (await h.post('/api/inkwell', undefined, assignee)).value.actor.id
  await h.command('member.role', { operatorId: assigneeId, role: 'sender' })
  const inputs = { enabled: true, title: 'Schedule the kickoff', assigneeId, dueDays: 7 }
  async function send(scenario, sendAt) {
    const recipients = roles.map((_, i) => ({ name: `Client ${i + 1}`, email: `${scenario}-${i}@client.example` }))
    const envelope = (await h.command('template.use', { id, recipients })).result.id
    await h.command('envelope.approve', { id: envelope, eligible: true, ...(sendAt ? { sendAt } : {}) })
    return {
      envelope,
      async signer(i = 0) {
        const person = recipients[i]
        const invitation = await h.mail(person.email, viewOnly ? undefined : 'Please sign:')
        const path = '/api' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
        await h.post(path + '/code', {}, '')
        const code = (await h.mail(person.email, 'Your Inkwell verification code')).text.match(/\b\d{6}\b/)[0]
        const cookie = (await h.post(path + '/verify', { code }, '')).cookie
        await h.agree(path, cookie)
        const body = { commandId: crypto.randomUUID(), consent: true, values: fields[i] ? { [fields[i].id]: person.name } : {} }
        return { cookie, body, view: () => h.post(path + '/document', undefined, cookie), sign: (input = body, session = cookie, status = 200) => h.post(path + '/sign', input, session, status) }
      },
    }
  }
  return { id, title, rulePath, save, list, assignee, inputs, send }
}

const verifiedSigning = testVariants(test, "AGENT-005: only verified signing triggers the task")
verifiedSigning('AGENT-005: only the owner authorizes an onboarding task, and verified final signing and replay produce exactly one task and receipt', async () => {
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

const pendingHandoffs = testVariants(test, "AGENT-005: pending tasks remain tied to the rule and confirmation")
pendingHandoffs('AGENT-005: revoking an in-flight rule leaves a visible refusal and creates no task, even after enabling a replacement', async () => {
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

verifiedSigning('AGENT-005: verified view-only completion does not assign a post-signing task', async () => {
  const h = await harness()
  try {
    const f = await fixture(h, 1, true)
    await f.save({ ...f.inputs, revision: null })
    const sent = await f.send('view-only')
    const viewer = await sent.signer()
    await viewer.view()
    const { envelope } = (await h.post('/api/inkwell/envelopes/' + sent.envelope)).value
    assert.equal(envelope.status, 'completed')
    assert.equal(envelope.signers[0].signedAt, undefined)
    assert.deepEqual(await f.list(), [])
  } finally { await h.close() }
})

pendingHandoffs('AGENT-005: scheduled approval recovery keeps each signing handoff tied to its own confirmation', async () => {
  const h = await harness()
  try {
    const f = await fixture(h)
    const schedule = { at: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16), timeZone: 'Pacific/Honolulu' }
    const read = async id => (await h.post('/api/inkwell/envelopes/' + id)).value.envelope
    const pass = async id => h.scheduled(Date.parse((await read(id)).scheduled.at) + 60_000)
    const setPolicy = async change => {
      const { policies } = (await h.post('/api/inkwell/send-policies')).value
      const { version } = policies.find(p => p.source === 'template')
      await h.command('account.send_policy', { source: 'template', expectedVersion: version, ...change })
    }
    let rule = (await f.save({ ...f.inputs, revision: null })).value
    const held = await f.send('held', schedule)
    await setPolicy({ mode: 'off' })
    await pass(held.envelope)
    assert.ok((await read(held.envelope)).sendHold)
    await setPolicy({ mode: 'person' })
    rule = (await f.save({ ...f.inputs, revision: rule.revision, title: 'Reconfirmed kickoff' })).value
    await h.command('envelope.approve', { id: held.envelope, eligible: true })
    await (await held.signer()).sign()
    assert.equal((await f.list()).find(r => r.envelopeId === held.envelope).taskTitle, rule.title)

    const gated = await f.send('gated', schedule)
    const approver = await h.invite('release.approver@harbour.example', 'admin')
    await h.command('account.internal_approval', { rule: { approverEmail: 'release.approver@harbour.example', threshold: { field: 'Absent amount', above: '10000' } } })
    const ownerId = (await h.post('/api/inkwell')).value.actor.id
    const { scope: group } = (await h.post('/api/inkwell/send-policy-scopes', {
      kind: 'group', name: 'Operations', members: [ownerId], expectedVersion: 0, commandId: crypto.randomUUID(),
    })).value
    await h.command('account.send_policy', {
      source: 'template', scope: 'group', scopeId: group.id, expectedVersion: 0, requireInternalApproval: true,
    })
    await pass(gated.envelope)
    assert.equal((await read(gated.envelope)).internalApproval.state, 'pending')
    await f.save({ ...f.inputs, revision: rule.revision, title: 'Replacement kickoff' })
    await h.command('envelope.internal_decide', { id: gated.envelope, decision: 'approve' }, approver)
    await (await gated.signer()).sign()
    const refusal = (await f.list()).find(r => r.envelopeId === gated.envelope)
    assert.equal(refusal.state, 'rule_revoked', 'a policy-added approver preserves the original confirmation')
    assert.equal(refusal.taskTitle, null)
  } finally { await h.close() }
})

function readTarJson(bytes, wanted) {
  const decoder = new TextDecoder()
  for (let offset = 0; offset + 512 <= bytes.length;) {
    const name = decoder.decode(bytes.subarray(offset, offset + 100)).split('\0')[0]
    if (!name) break
    const length = parseInt(decoder.decode(bytes.subarray(offset + 124, offset + 136)), 8)
    offset += 512
    if (name === wanted) return JSON.parse(decoder.decode(bytes.subarray(offset, offset + length)))
    offset += Math.ceil(length / 512) * 512
  }
  assert.fail('Missing TAR entry ' + wanted)
}

test('AGENT-005 and PORT-001: onboarding receipts survive archive restore without standing rules or membership, and travel with selected document custody', async () => {
  const h = await harness()
  const destination = await harness()
  try {
    const f = await fixture(h)
    const rule = (await f.save({ ...f.inputs, revision: null })).value
    const sent = await f.send('exported')
    await (await sent.signer()).sign()
    const [receipt] = await f.list()

    const { id: job } = (await h.post('/api/inkwell/exports', { scope: 'selected', ids: [sent.envelope] })).value
    const { bytes } = await h.post(`/api/inkwell/exports/${job}/download`)
    const custody = readTarJson(bytes, `envelopes/${sent.envelope}/custody.json`)
    const { envelopeId, envelopeTitle, ...completed } = receipt
    assert.equal(custody.envelope.id, envelopeId)
    assert.equal(custody.envelope.title, envelopeTitle)
    assert.deepEqual(custody.onboardingReceipt, {
      ...completed, templateId: f.id, ruleRevision: rule.revision, assigneeId: f.inputs.assigneeId,
    })

    const { value: archive } = await h.post('/api/inkwell/archive')
    const manifest = JSON.parse(archive.ndjson.split('\n')[0])
    assert.ok(manifest.excludedTables.includes('iw_onboarding_rules'))
    assert.ok(manifest.tables.some(table => table.name === 'iw_onboarding_handoffs'))
    const sameEmail = await destination.invite('jamal@harbour.example', 'member')
    assert.deepEqual((await destination.post(activityPath, undefined, sameEmail)).value.receipts, [])
    await destination.post('/api/inkwell/archive/restore', { archive })
    assert.deepEqual((await destination.post(activityPath)).value.receipts, [receipt])
    assert.equal((await destination.post(f.rulePath)).value.rule, null)
    assert.deepEqual((await destination.post(activityPath, undefined, sameEmail)).value.receipts, [], 'restoring a receipt does not assign it to a different member with the same email')
    await destination.post('/api/inkwell/erase', { id: sent.envelope, confirmation: 'ERASE' })
    assert.deepEqual((await destination.post(activityPath)).value.receipts, [])
  } finally {
    await destination.close()
    await h.close()
  }
})
