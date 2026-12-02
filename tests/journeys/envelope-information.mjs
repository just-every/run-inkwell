// AGENT-002: an editor approves each contact in the built app. Replies enter through the signed fake-mail webhook.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const app = await startInkwellWithMail({ inbound: true })
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const agreement = 'Harbour supplier agreement'
const signerEmail = 'signer@clients.example', financeEmail = 'finance@clients.example'
const editorEmail = 'editor@harbour.example'
const subject = `Information needed: ${agreement}`
const questions = () => app.sent().filter(message => message.subject === subject)
const cookieForBrowser = cookie => ({ name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1), url: app.origin })

try {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792]).drawText('Supplier agreement, price USD 1500')
  const original = Buffer.from(await pdf.save())
  const taxForm = await PDFDocument.create()
  taxForm.addPage([612, 792]).drawText('Synthetic W-9 for test only')
  const w9 = { filename: 'supplier-w9.pdf', bytes: Buffer.from(await taxForm.save()) }
  const field = (id, label, type, y) => ({ id, label, type, signer: 0, page: 0, x: .1, y, width: .4, height: .05 })
  const price = { value: '1500', source: 'Sender input' }
  const { id } = await app.command('envelope.prepare', {
    title: agreement, filename: 'supplier.pdf', pdfBase64: original.toString('base64'),
    signers: [{ name: 'Mara Client', email: signerEmail }],
    fields: [field('signature', 'Signature', 'signature', .7), field('title', 'Signer title', 'title', .5),
      { ...field('price', 'Agreement price', 'text', .4), prefill: price }],
  })
  const envelopePath = `/api/inkwell/envelopes/${id}`
  await app.call('/auth/invite', { cookie: app.owner, body: { email: editorEmail, displayName: 'Harbour Editor', role: 'member' }, status: 202 })
  const invite = new URL(app.mail(editorEmail, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  const { cookie: editorCookie } = await app.call('/auth/confirm', { body: { token: invite.searchParams.get('token') }, status: 303 })
  const { actor: editor } = (await app.call('/api/inkwell', { cookie: editorCookie })).value
  await app.command('member.role', { operatorId: editor.id, role: 'sender' })
  await app.command('envelope.share', { id, email: editorEmail, access: 'edit' })

  const context = await app.browser.newContext({ viewport: { width: 390, height: 844 } })
  await context.addCookies([cookieForBrowser(editorCookie)])
  const page = await context.newPage()
  const openDraft = async () => {
    await page.goto(`${app.origin}/app`)
    await page.getByRole('row', { name: new RegExp(agreement) }).click()
    await page.getByRole('region', { name: agreement, exact: true }).waitFor()
  }
  await openDraft()
  const panel = page.getByRole('region', { name: 'Missing information', exact: true })
  const refresh = panel.getByRole('button', { name: 'Refresh missing information' })
  const titleApproval = panel.getByRole('button', { name: 'Approve and email title question' })
  const w9Approval = panel.getByRole('button', { name: 'Approve and email W-9 question' })
  const waiting = panel.getByText(/Question sent · Waiting for reply/)
  await expect(panel.getByText('Missing title for Mara Client')).toBeVisible()
  await expect(panel.getByText(`Signer title · ${signerEmail}`)).toBeVisible()
  await expect(w9Approval).toBeDisabled()
  await axe(page, 'AGENT-002 editor at 390px')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(titleApproval).toBeVisible()
  await axe(page, 'AGENT-002 editor at 1440px')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(questions().length, 0, 'opening the panel does not send mail')

  await titleApproval.click()
  await expect(waiting).toHaveCount(1)
  await expect(titleApproval).toHaveCount(0)
  assert.deepEqual(questions().map(({ to, text }) => [to, text]), [[[signerEmail], 'What is your signing title? Reply with only your title.']])
  const titleSource = await app.reply(questions()[0], signerEmail, 'Director of Operations')
  await refresh.click()
  await expect(panel.getByText(/Title added to draft/)).toBeVisible()
  await panel.getByText(`Authenticated reply from ${signerEmail}`, { exact: true }).click()
  await expect(panel.getByText('Director of Operations', { exact: true })).toBeVisible()
  await expect(panel.getByText(`Email reference ${titleSource}`, { exact: false })).toBeVisible()
  const draft = async () => (await app.call(envelopePath, { cookie: editorCookie })).value.envelope
  assert.deepEqual((await draft()).fields.find(field => field.id === 'title').prefill,
    { value: 'Director of Operations', source: `Authenticated email ${titleSource} from ${signerEmail}` })

  const askForW9 = async () => {
    const before = questions().length
    await panel.getByLabel('W-9 contact email').fill(financeEmail)
    await w9Approval.click()
    await expect(waiting).toHaveCount(1)
    const sent = questions().slice(before)
    assert.deepEqual(sent.map(({ to, text }) => [to, text]), [[[financeEmail], 'Please reply with the missing W-9 as one PDF attachment.']])
    return sent[0]
  }
  const proposal = 'Change the price to $2000 instead.'
  const priceSource = await app.reply(await askForW9(), financeEmail, proposal, { attachment: w9 })
  await refresh.click()
  await expect(panel.getByText(/Flagged for review · Agreement unchanged/)).toBeVisible()
  await panel.getByText(`Authenticated reply from ${financeEmail}`, { exact: true }).click()
  await expect(panel.getByText(proposal, { exact: true })).toBeVisible()
  await expect(panel.getByText(`Email reference ${priceSource}`, { exact: false })).toBeVisible()
  const downloadLink = panel.getByRole('link', { name: 'Download private W-9' })
  await expect(downloadLink).toHaveCount(0)
  assert.deepEqual((await draft()).fields.find(field => field.id === 'price').prefill, price)

  const w9Source = await app.reply(await askForW9(), financeEmail, 'Attached.', { attachment: w9 })
  await refresh.click()
  await expect(panel.getByText(/W-9 received privately/)).toBeVisible()
  await expect(panel.getByText(`Email reference ${w9Source}`, { exact: true })).toBeVisible()
  const attachmentPath = await downloadLink.getAttribute('href')
  const downloadEvent = page.waitForEvent('download')
  await downloadLink.click()
  assert.equal(digest(await readFile(await (await downloadEvent).path())), digest(w9.bytes))
  assert.equal((await draft()).originalSha256, digest(original))
  assert.equal(questions().length, 3, 'each approval sent one question')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await app.command('envelope.share', { id, email: editorEmail, access: 'view' })
  await openDraft()
  await expect(panel).toHaveCount(0)
  await app.call(`${envelopePath}/information`, { cookie: editorCookie, status: 403 })
  await app.call(attachmentPath, { cookie: editorCookie, status: 403 })
  await context.close()

  await app.command('envelope.approve', { id, eligible: true })
  const signer = await app.verify(signerEmail)
  const signerContext = await app.browser.newContext({ viewport: { width: 1440, height: 900 } })
  await signerContext.addCookies([cookieForBrowser(signer.cookie)])
  const signing = await signerContext.newPage()
  await signing.goto(app.origin + signer.path.replace('/api/sign/', '/sign/'))
  const fields = signing.locator('.iw-sign-fields')
  await expect(fields.getByRole('textbox', { name: /Signer title/ })).toHaveValue('Director of Operations')
  await expect(fields.getByRole('textbox', { name: /Agreement price/ })).toHaveValue('1500')
  await expect(signing.getByRole('region', { name: 'Supplemental documents' })).toHaveCount(0)
  await expect(signing.getByText('Download private W-9')).toHaveCount(0)
  await signerContext.close()
  console.log('AGENT-002 browser journey passed: approved questions, sourced title prefill, flagged price, and editor-only W-9 custody')
} finally {
  await app.close()
}
