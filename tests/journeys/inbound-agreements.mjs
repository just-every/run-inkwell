// AGENT-009: the built owner and signer screens, with signed intake and PDF custody at the Resend edge.
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const signerEmail = 'procurement@harbour.example'
const signerName = 'Mara Quinn'
const forwarder = 'buyer@harbour.example'
const vendor = 'nda@vendor.example'
const pdf = await PDFDocument.create()
pdf.addPage([612, 792]).drawText('Synthetic vendor NDA')
const bytes = Buffer.from(await pdf.save())
const attachments = new Map()
const app = await startInkwellWithMail({
  inbound: true,
  networkEdge(request) {
    const url = new URL(request.url)
    const metadata = attachments.get(url.pathname.split('/').at(-1))
    if (!metadata || request.method !== 'GET') return
    if (url.hostname === 'api.resend.com' && url.pathname.includes('/attachments/')) return Response.json(metadata)
    if (url.hostname === 'inbound-cdn.resend.com') return new Response(bytes)
  },
})

async function browserPage(cookie, width) {
  const context = await app.browser.newContext({ viewport: { width, height: 900 } })
  await context.addCookies([cookie])
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  return page
}
async function settings(page) {
  await page.goto(app.origin + '/app')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  return page.getByRole('region', { name: 'Inbound agreements', exact: true })
}
async function openAgreement(page, title) {
  await page.goto(app.origin + '/app')
  // On a wide screen the workspace can already have opened the first draft.
  const detail = page.getByRole('region', { name: title, exact: true })
  const row = page.getByRole('row', { name: new RegExp(title) })
  await row.waitFor()
  if (!await detail.isVisible()) await row.click()
  await detail.waitFor()
  return detail
}
function forwarded(address, subject) {
  const id = crypto.randomUUID()
  const attachment = { id: crypto.randomUUID(), filename: 'vendor-nda.pdf', content_type: 'application/pdf', size: bytes.length }
  attachments.set(attachment.id, {
    ...attachment,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    download_url: `https://inbound-cdn.resend.com/${id}/attachments/${attachment.id}`,
  })
  return { id, from: forwarder, to: [address], subject, text: 'Private forwarded message', headers: {}, attachments: [attachment] }
}

try {
  await app.call('/auth/invite', { cookie: app.owner, body: { email: signerEmail, displayName: signerName, role: 'member' }, status: 202 })
  const invitation = app.mail(signerEmail, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
  const token = new URL(invitation).searchParams.get('token')
  const signerSession = (await app.call('/auth/confirm', { body: { token }, status: 303 })).cookie
  const signerId = (await app.call('/api/inkwell', { cookie: signerSession })).value.actor.id
  await app.command('member.role', { operatorId: signerId, role: 'sender' })
  const split = signerSession.indexOf('=')
  const signer = await browserPage({ name: signerSession.slice(0, split), value: signerSession.slice(split + 1), url: app.origin }, 390)
  const owner = await browserPage(app.ownerCookie(), 1440)
  const setup = await settings(owner)
  await setup.getByText('No active inbound grant.').waitFor()
  await setup.getByLabel('Approved forwarder email').fill(forwarder)
  await setup.getByLabel('Business signing role').fill('Procurement signer')
  await setup.getByLabel('Internal signer').selectOption(signerId)
  const allowReturn = setup.getByRole('checkbox', { name: 'Allow the owner to return executed copies' })
  await expect(allowReturn).not.toBeChecked()
  await allowReturn.check()
  await setup.getByLabel('Return recipient email').fill(vendor)
  await axe(owner, 'Inbound grant setup')
  await setup.getByRole('button', { name: 'Grant inbound preparation' }).click()
  await setup.getByText('Inbound grant active.').waitFor()
  const address = await setup.getByLabel('Forwarding address').inputValue()
  assert.ok(/^agent\+[^@]+@replies\.harbour\.example$/.test(address), 'the owner receives a scoped forwarding address')
  await app.call('/api/inkwell/inbound-grant', { cookie: signerSession, status: 403 })

  async function signAgreement(title) {
    const detail = await openAgreement(signer, title)
    const origin = detail.getByRole('region', { name: 'Forwarded agreement' })
    await expect(origin).toContainText(forwarder)
    await expect(origin).toContainText('Procurement signer')
    await expect(detail.getByText(signerEmail, { exact: true })).toBeVisible()
    await expect(origin.getByText(vendor)).toHaveCount(0)
    await expect(origin.getByText('Private forwarded message')).toHaveCount(0)
    await expect(origin.getByRole('button', { name: 'Return executed copy' })).toHaveCount(0)
    await detail.getByRole('button', { name: 'View document and fields' }).click()
    await detail.locator('.iw-pdf-page[data-rendered]').waitFor()
    const originalPath = await detail.getByRole('link', { name: 'Original PDF', exact: true }).getAttribute('href')
    const original = await signer.request.get(new URL(originalPath, app.origin).href)
    assert.equal(original.status(), 200)
    assert.deepEqual(await original.body(), bytes)
    assert.ok(await signer.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the forwarded draft fits on a phone')
    await detail.getByRole('checkbox', { name: /I reviewed this envelope/ }).check()
    await detail.getByRole('button', { name: 'Approve and sign now' }).click()
    await signer.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
    await signer.getByRole('button', { name: 'Agree and continue' }).click()
    await signer.getByRole('textbox', { name: 'Signature Page 1 · signature' }).fill(signerName)
    await signer.getByRole('checkbox', { name: /consent to electronic signatures/ }).check()
    await signer.getByRole('button', { name: 'Sign document' }).click()
    await signer.getByRole('heading', { name: 'All signatures are complete.' }).waitFor()
    return (await app.call('/api/inkwell/envelopes', { cookie: signerSession })).value.envelopes.find(envelope => envelope.title === title).id
  }

  const first = forwarded(address, 'Vendor NDA for review')
  const eventId = crypto.randomUUID()
  await app.receiveInbound(first, { eventId })
  await app.receiveInbound(first, { eventId, status: 409 })
  await app.receiveInbound(first, { status: 409 })
  assert.equal((await app.call('/api/inkwell/envelopes', { cookie: signerSession })).value.envelopes.length, 1)
  assert.ok(app.mail(signerEmail, 'Inbound agreement prepared'))
  assert.equal(app.mail(signerEmail, 'Please sign:'), undefined)
  assert.equal(app.mail(vendor, ''), undefined)
  const draft = await openAgreement(owner, first.subject)
  await draft.getByText('The executed copy can be returned after signing is complete.').waitFor()
  await expect(draft.getByText('Only the assigned internal signer can approve this agreement.')).toBeVisible()
  await expect(draft.getByRole('button', { name: /^Approve and (sign now|invite first recipient|schedule)$/ })).toHaveCount(0)
  await expect(draft.getByRole('button', { name: 'Return executed copy' })).toHaveCount(0)
  const id = await signAgreement(first.subject)

  const completed = await openAgreement(owner, first.subject)
  const inbound = completed.getByRole('region', { name: 'Forwarded agreement' })
  await expect(inbound.getByText(vendor, { exact: false })).toBeVisible()
  await inbound.getByRole('button', { name: 'Return executed copy' }).click()
  await inbound.getByRole('status').filter({ hasText: 'Executed copy sent.' }).waitFor()
  await expect(inbound.getByRole('button', { name: 'Return executed copy' })).toHaveCount(0)
  const returned = app.mail(vendor, 'Executed agreement:')
  assert.deepEqual(returned.attachments.map(attachment => attachment.filename), ['executed-agreement.pdf', 'certificate.pdf'])
  for (const [index, kind] of ['signed', 'certificate'].entries()) {
    const artifact = await owner.request.get(`${app.origin}/api/inkwell/envelopes/${id}/artifacts/${kind}`)
    assert.equal(artifact.status(), 200)
    assert.deepEqual(Buffer.from(returned.attachments[index].content, 'base64'), await artifact.body())
  }
  await app.call('/api/inkwell/inbound-return', { cookie: app.owner, body: { id }, status: 409 })

  const second = forwarded(address, 'Vendor NDA held for return')
  await app.receiveInbound(second)
  const heldId = await signAgreement(second.subject)
  await app.call('/api/inkwell/inbound-return', { cookie: signerSession, body: { id: heldId }, status: 403 })
  const held = await openAgreement(owner, second.subject)
  const staleReturn = held.getByRole('button', { name: 'Return executed copy' })
  await staleReturn.waitFor()
  const otherOwner = await browserPage(app.ownerCookie(), 390)
  const activeGrant = await settings(otherOwner)
  await activeGrant.getByText('Inbound grant active.').waitFor()
  assert.ok(await otherOwner.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the owner grant fits on a phone')
  await activeGrant.getByRole('button', { name: 'Revoke inbound grant' }).click()
  await activeGrant.getByText('No active inbound grant.').waitFor()
  await expect(activeGrant.getByLabel('Forwarding address')).toHaveCount(0)
  await staleReturn.click()
  await held.getByRole('alert').filter({ hasText: 'The return grant is inactive' }).waitFor()
  await expect(staleReturn).toHaveCount(0)
  await app.receiveInbound(forwarded(address, 'Vendor NDA after revocation'), { status: 403 })
  assert.equal(app.sent().filter(mail => mail.to.includes(vendor)).length, 1, 'only the first executed copy was returned')
  console.log('AGENT-009: owner setup, one authenticated draft, human signing, exact once-only return and revocation passed')
} finally {
  await app.close()
}
