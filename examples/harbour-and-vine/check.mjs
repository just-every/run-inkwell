import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from '../../tests/harness.mjs'
import agreement from './agreement.json' with { type: 'json' }
import { tastingPdf } from './agreement.mjs'

test('Harbour & Vine configures expiry, prepares venue-labelled bookings and exports the selected venue', async () => {
  const app = await harness()
  try {
    const { title, filename, role, customFields, venues, subject, message, expiryDays } = agreement
    const document = {
      title,
      filename,
      pdfBase64: Buffer.from(await tastingPdf()).toString('base64'),
      fields: [{ id: 'signature-0', label: 'Signature', type: 'signature', signer: 0, page: 0, x: 0.1, y: 0.47, width: 0.4, height: 0.07 }],
    }
    const recipients = [{ name: 'Ari Chen', email: 'ari@example.test' }]
    const read = async (id, installation = app) =>
      (await installation.send('/api/inkwell/envelopes/' + id, undefined, installation.owner)).value.envelope
    const expiry = envelope => Date.parse(envelope.expiresAt) - Date.parse(envelope.createdAt)
    const existing = (await app.command('envelope.prepare', { ...document, signers: recipients })).result.id
    const before = (await app.send('/api/inkwell/envelope-defaults', undefined, app.owner)).value.defaults

    await app.command('account.envelope_defaults', { expiryDays, reminders: before.reminders, expectedVersion: before.version })
    assert.equal(expiry(await read(existing)), before.expiryDays * 86_400_000)

    const template = (await app.command('template.save', {
      ...document, roles: [{ role, order: 1 }], customFields, subject, message,
    })).result
    await app.command('template.use', { id: template.id, recipients }, app.owner, 400)

    const prepare = async venue => (await app.command('template.use', {
      id: template.id, recipients, customFields: [{ ...customFields[0], value: venue }],
    })).result.id
    const selected = await prepare(venues[0])
    const other = await prepare(venues[1])
    assert.equal(expiry(await read(selected)), expiryDays * 86_400_000)

    const listed = (await app.send('/api/inkwell/envelopes', undefined, app.owner)).value.envelopes
    assert.equal(listed.find(item => item.id === selected)?.customFields?.[0]?.value, venues[0])
    assert.equal(listed.find(item => item.id === other)?.customFields?.[0]?.value, venues[1])
    const query = new URLSearchParams({ customField: customFields[0].name, customValue: venues[0] })
    const matching = (await app.send('/api/inkwell/envelopes?' + query, undefined, app.owner)).value.envelopes
    assert.deepEqual(matching.map(item => item.id), [selected])
    const search = new URLSearchParams({ q: venues[1] })
    const found = (await app.send('/api/inkwell/envelopes?' + search, undefined, app.owner)).value.envelopes
    assert.deepEqual(found.map(item => item.id), [other])
    const csv = await app.send('/api/inkwell/envelopes.csv?' + query, undefined, app.owner)
    assert.equal(csv.status, 200)
    assert.ok(csv.value.includes(selected) && csv.value.includes(venues[0]))
    assert.ok(!csv.value.includes(other) && !csv.value.includes(venues[1]))

    const backup = await app.send('/api/inkwell/archive', undefined, app.owner)
    assert.equal(backup.status, 200)
    const restored = await harness({ mailProvider: null })
    try {
      assert.equal((await restored.send('/api/inkwell/envelopes/' + selected, undefined, restored.owner)).status, 404)
      await restored.post('/api/inkwell/archive/restore', { archive: backup.value })
      const original = await read(selected)
      const booking = await read(selected, restored)
      for (const field of ['customFields', 'subject', 'message', 'expiresAt', 'fields', 'originalSha256']) {
        assert.deepEqual(booking[field], original[field], field)
      }
      const templates = (await restored.send('/api/inkwell/templates', undefined, restored.owner)).value.templates
      const restoredTemplate = templates.find(item => item.id === template.id)
      assert.ok(restoredTemplate)
      assert.deepEqual(restoredTemplate.customFields, customFields)
      assert.equal(restoredTemplate.subject, subject)
      assert.equal(restoredTemplate.message, message)
      const destinationDefaults = await restored.send('/api/inkwell/envelope-defaults', undefined, restored.owner)
      assert.deepEqual(destinationDefaults.value.defaults, before)
      const again = await restored.send('/api/inkwell/archive', undefined, restored.owner)
      assert.equal(again.status, 200)
      const closing = archive => JSON.parse(archive.ndjson.trim().split('\n').at(-1)).contentHash
      assert.equal(closing(again.value), closing(backup.value))
    } finally {
      await restored.close()
    }

    assert.equal(app.sent(), 0, 'drafts send no invitations')
    await app.command('envelope.approve', { id: selected, eligible: true })
    const invitation = await app.mail(recipients[0].email, subject)
    assert.ok(invitation?.text.includes(message), 'the invitation contains the configured customer wording')
  } finally {
    await app.close()
  }
})
