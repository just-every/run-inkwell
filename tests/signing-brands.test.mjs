import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const brandsPath = '/api/inkwell/signing-brands'
const brand = {
  name: 'Harbour Studio', logoUrl: 'https://assets.harbour.example/logo.png',
  primaryColor: '#113355', secondaryColor: '#EEBB66', senderName: 'Harbour contracts',
  sendingDomain: 'Mail.Harbour.Example', replyTo: 'support@harbour.example', footer: 'Questions? Contact our contracts team.',
}
const invitePath = mail => {
  const match = mail?.text.match(/http:\/\/[^\s]+(\/sign\/[a-f0-9]{64})/)
  assert.ok(match, 'mail contains a signing link')
  return '/api' + match[1]
}
async function definition() {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  return {
    title: 'Harbour services', filename: 'services.pdf',
    pdfBase64: Buffer.from(await pdf.save()).toString('base64'), roles: [{ role: 'Client' }],
    fields: [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }],
  }
}

test('SIGNX-006: native admins manage brands, template drafts retain their brand, and unassigned templates use defaults', async () => {
  const h = await harness()
  try {
    const admin = await h.invite('brands.admin@harbour.example', 'admin')
    const sender = await h.invite('brands.sender@harbour.example', 'member')
    const senderId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
    await h.command('member.role', { operatorId: senderId, role: 'sender' })
    assert.equal((await h.send(brandsPath)).status, 401)
    assert.equal((await h.send(brandsPath, undefined, sender)).status, 403)
    await h.command('account.signing_brand', brand, '', 401)
    await h.command('account.signing_brand', brand, sender, 403)
    for (const invalid of [
      { primaryColor: '#123456; color: red' },
      { senderName: 'Harbour\r\nBcc: extra@example.com' },
      { replyTo: 'first@example.com,second@example.com' },
      { sendingDomain: 'https://mail.harbour.example' },
      { logoUrl: 'https://assets.harbour.example/logo.png?private=preview' },
    ]) await h.command('account.signing_brand', { ...brand, ...invalid }, admin, 400)

    const { result: saved } = await h.command('account.signing_brand', brand, admin)
    const { result: template } = await h.command('template.save', await definition(), sender)
    const assign = { id: template.id, version: 1, brandId: saved.id }
    await h.command('template.assign_brand', assign, sender, 403)
    await h.command('template.assign_brand', { ...assign, brandId: crypto.randomUUID() }, admin, 404)
    await h.command('template.assign_brand', assign, admin)
    await h.command('template.assign_brand', { ...assign, brandId: null }, admin, 409)
    await h.command('template.update', { ...await definition(), id: template.id }, sender)

    const prepare = async email => (await h.command('template.use', {
      id: template.id, recipients: [{ name: 'Mara Quinn', email }],
    }, sender)).result.id
    const email = 'queued@clients.example', id = await prepare(email)
    const updated = { ...brand, ...saved, name: 'Harbour Services', sendingDomain: 'new.harbour.example' }
    await h.command('account.signing_brand', updated, admin)
    await h.command('account.signing_brand', updated, admin, 409)
    await h.command('envelope.approve', { id, eligible: true }, sender)
    const original = await h.mail(email, 'Please sign:')
    assert.equal(original.from, 'Harbour contracts <inkwell@mail.harbour.example>')
    assert.equal(original.reply_to, brand.replyTo)
    const signedOut = await h.send(invitePath(original))
    assert.equal(signedOut.status, 200)
    assert.deepEqual(signedOut.value.brand, {
      name: brand.name, logoUrl: brand.logoUrl, primaryColor: brand.primaryColor, secondaryColor: '#eebb66',
    })
    await h.post(invitePath(original) + '/code', {}, '')
    const codeNotice = await h.mail(email, 'Your Inkwell verification code')
    assert.equal(codeNotice.from, 'Inkwell <inkwell@harbour.example>')
    assert.equal(codeNotice.reply_to, undefined)
    await h.command('envelope.resend', { id, signer: 0 }, sender)
    const resent = await h.mail(email, 'Please sign:')
    assert.equal(resent.from, original.from)
    assert.equal(resent.reply_to, original.reply_to)
    assert.equal(invitePath(resent), invitePath(original), 'resending preserves the signing link and its brand')

    const next = 'next@clients.example'
    await h.command('envelope.approve', { id: await prepare(next), eligible: true }, sender)
    assert.equal((await h.mail(next, 'Please sign:')).from, 'Harbour contracts <inkwell@new.harbour.example>')
    await h.command('template.assign_brand', { ...assign, version: 3, brandId: null }, admin)
    const unbranded = 'unbranded@clients.example'
    await h.command('envelope.approve', { id: await prepare(unbranded), eligible: true }, sender)
    const defaultMail = await h.mail(unbranded, 'Please sign:')
    assert.equal(defaultMail.from, 'Inkwell <inkwell@harbour.example>')
    assert.equal(defaultMail.reply_to, undefined)
    assert.equal((await h.send(invitePath(defaultMail))).value.brand, undefined)
    assert.equal((await h.send(invitePath(original))).value.brand.name, brand.name)

    const { value: audit } = await h.send('/api/inkwell/audit?limit=200', undefined, admin)
    assert.ok(audit.entries.some(entry => entry.action === 'signing_brand.changed' &&
      entry.before.name === brand.name && entry.after.name === updated.name))
    assert.ok(audit.entries.some(entry => entry.action === 'template.brand_assigned' &&
      entry.before.brandId === null && entry.after.brandId === saved.id))
    assert.ok(!JSON.stringify(audit).includes(brand.logoUrl) && !JSON.stringify(audit).includes(brand.footer))
  } finally {
    await h.close()
  }
})

test('SIGNX-006: managed mail cannot silently drop the branded From or Reply-To', async () => {
  const h = await harness({ mailProvider: 'rer', bindings: { MAIL_RELAY_URL: 'https://relay.example/send' } })
  try {
    const { result: saved } = await h.command('account.signing_brand', brand)
    const { result: template } = await h.command('template.save', await definition())
    await h.command('template.assign_brand', { id: template.id, version: 1, brandId: saved.id })
    const { result: draft } = await h.command('template.use', {
      id: template.id, recipients: [{ name: 'Mara Quinn', email: 'client@clients.example' }],
    })
    const { error } = await h.command('envelope.approve', { id: draft.id, eligible: true }, h.owner, 409)
    assert.match(error, /custom sending domains and reply-to addresses/)
    assert.equal(h.attempted().length, 0)
    assert.equal((await h.send('/api/inkwell/envelopes/' + draft.id, undefined, h.owner)).value.envelope.status, 'prepared')
  } finally {
    await h.close()
  }
})
