import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { harness } from './harness.mjs'
import { adjacentSigningBlocks, parties, targets, unmarkedAgreement } from './fixtures/unmarked-agreement.mjs'

test('PREP-006: company opt-in, six detected boxes and only accepted fields in the unsent draft', async () => {
  const h = await harness()
  try {
    const path = '/api/inkwell/documents/suggestions'
    const bytes = await unmarkedAgreement()
    const sha = createHash('sha256').update(bytes).digest('hex')
    const pdfBase64 = Buffer.from(bytes).toString('base64')
    const suggest = async (options = {}) => {
      const response = await h.mf.dispatchFetch(h.origin + path + (options.query ?? ''), {
        method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/pdf', ...options.headers }, body: options.bytes ?? bytes,
      })
      assert.equal(response.status, options.status ?? 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return response.json()
    }
    const count = async () => Number(await h.db.prepare('SELECT count(*) AS total FROM iw_envelopes').first('total'))
    assert.deepEqual((await h.send(path, undefined, h.owner)).value.policy, { enabled: false, healthcare: false })
    assert.deepEqual((await h.post('/api/inkwell/documents/fields', { pdfBase64 })).value.fields, [], 'ordinary upload makes no placements')
    await suggest({ status: 403 })
    await suggest({ headers: { cookie: '' }, status: 401 })
    await suggest({ headers: { origin: 'https://outside.example' }, status: 403 })

    const sender = await h.invite('sender@harbour.example', 'member')
    const senderId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
    await h.command('member.role', { operatorId: senderId, role: 'sender' })
    const viewer = await h.invite('viewer@harbour.example', 'member')
    const viewerId = (await h.send('/api/inkwell', undefined, viewer)).value.actor.id
    await h.command('member.role', { operatorId: viewerId, role: 'viewer' })
    await h.command('account.document_detection', { enabled: true, healthcare: false }, sender, 403)
    await h.command('account.document_detection', { enabled: true, healthcare: false })
    await h.post('/api/inkwell/contacts', { name: parties[0].name, email: parties[0].email })
    await suggest({ headers: { cookie: viewer }, status: 403 })
    await suggest({ headers: { authorization: 'Bearer invalid' }, status: 403 })
    const suggestions = await suggest({ headers: { cookie: sender } })
    assert.equal(await count(), 0)
    assert.equal(suggestions.fields.length, targets.length, 'only the six recorded positions are proposed')
    assert.deepEqual(suggestions.recipients.map(({ party, name, email, page }) => ({ party, name, email, page })),
      parties.map(({ name, email }, party) => ({ party, name, email, page: party })))
    const witnesses = await suggest({ bytes: await unmarkedAgreement({ sharedRole: true }) })
    assert.deepEqual(witnesses.recipients.map(({ role, email }) => ({ role, email })), parties.map(({ email }) => ({ role: 'Witness', email })))
    assert.ok(witnesses.fields.every(({ field }) => field.signer === field.page), 'two people with the same role receive separate field suggestions')
    await h.post('/api/inkwell/contacts', { name: parties[0].name, email: 'another-mara@harbour.example' })
    const ambiguous = await suggest({ headers: { 'content-type': 'Application/PDF; charset=binary' } })
    assert.equal(ambiguous.recipients[0].email, '', 'an ambiguous contact name supplies no email')
    const adjacent = await suggest({ bytes: await adjacentSigningBlocks() })
    assert.deepEqual(adjacent.recipients.map(({ name, email }) => ({ name, email })), [
      { name: parties[0].name, email: '' },
      { name: parties[1].name, email: parties[1].email },
    ], 'an email under the next party heading belongs only to that party')
    assert.deepEqual(adjacent.fields.map(({ field }) => field.signer), [0, 1])
    for (const target of targets) {
      const { field, confidence } = suggestions.fields.find(({ field }) => field.type === target.type && field.signer === target.signer) ?? {}
      assert.ok(field, `missing ${target.type} for party ${target.signer + 1}`)
      assert.equal(field.page, target.page)
      assert.ok(['high', 'moderate'].includes(confidence))
      const x = field.x * 612, y = field.y * 792, width = field.width * 612, height = field.height * 792
      assert.ok(Math.hypot(x + width / 2 - target.x - target.width / 2, y + height / 2 - target.y - target.height / 2) <= 12)
      assert.ok(Math.abs(width - target.width) <= target.width * .25 && Math.abs(height - target.height) <= target.height * .25)
      assert.deepEqual(field.detection, { provider: 'local', model: 'inkwell-layout-v2', documentSha256: sha })
      assert.equal(field.prefill, undefined)
    }

    const { fields: proposed } = suggestions
    const fields = proposed.filter(({ field }) => !(field.type === 'date_signed' && field.signer === 1)).map(({ field }) => field)
    fields.find(field => field.type === 'full_name').label = 'Name reviewed by sender'
    const input = { title: 'Unmarked service agreement', filename: 'agreement.pdf', pdfBase64, signers: parties.map(({ name, email }) => ({ name, email })), fields }
    const id = (await h.command('envelope.prepare', input)).result.id
    const saved = (await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)).value.envelope
    assert.equal(saved.status, 'prepared')
    assert.deepEqual(saved.fields, fields)
    assert.equal((await suggest({ query: '?draft=' + id })).fields.length, 6, 'a human may review suggestions on an editable saved draft')
    await suggest({ query: '?draft=' + id, headers: { cookie: sender }, status: 403 })
    await h.command('account.healthcare', { enabled: true })
    assert.deepEqual((await h.send(path, undefined, h.owner)).value.policy, { enabled: false, healthcare: true })
    await suggest({ status: 403 })
    await h.command('account.document_detection', { enabled: true, healthcare: false }, h.owner, 409)
    await h.command('account.document_detection', { enabled: true, healthcare: true })
    await suggest()
    assert.ok(!h.logs().some(log => log.includes('Harbour Studio service agreement') || log.includes(parties[0].name)))
    const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const fresh = await harness({ mailProvider: null })
    try {
      assert.deepEqual((await fresh.send(path, undefined, fresh.owner)).value.policy, { enabled: false, healthcare: false })
      await fresh.command('account.document_detection', { enabled: true, healthcare: false })
      await fresh.command('account.healthcare', { enabled: true })
      await fresh.command('account.document_detection', { enabled: true, healthcare: true })
      await fresh.post('/api/inkwell/archive/restore', { archive })
      const restored = (await fresh.send('/api/inkwell/envelopes/' + id, undefined, fresh.owner)).value.envelope
      assert.deepEqual(restored.fields, saved.fields, 'all accepted field data survives the whole-installation archive')
      assert.deepEqual((await fresh.send(path, undefined, fresh.owner)).value.policy, { enabled: false, healthcare: true })
      await fresh.command('account.healthcare', { enabled: false })
      assert.deepEqual((await fresh.send(path, undefined, fresh.owner)).value.policy, { enabled: false, healthcare: false })
      await fresh.command('account.document_detection', { enabled: true, healthcare: false })
      const result = await fresh.mf.dispatchFetch(fresh.origin + path, {
        method: 'POST', headers: { origin: fresh.origin, cookie: fresh.owner, 'content-type': 'application/pdf' }, body: bytes,
      })
      assert.equal(result.status, 200)
      assert.equal((await result.json()).recipients[0].email, '', 'another installation does not look up the source contact book')
    } finally {
      await fresh.close()
    }
    await h.command('envelope.approve', { id, eligible: true })
    await suggest({ query: '?draft=' + id, status: 409 })
  } finally {
    await h.close()
  }
})
