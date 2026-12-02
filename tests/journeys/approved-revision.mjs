import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { axe, tabTo } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

async function documentWith(secondPage) {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (const line of ['Harbour supplier agreement', secondPage]) {
    pdf.addPage().drawText(line, { x: 50, y: 740, font })
  }
  return Buffer.from(await pdf.save()).toString('base64')
}

const app = await startInkwellWithMail()
try {
  const fields = [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 1, x: .1, y: .6, width: .7, height: .08 }]
  const approved = await documentWith('Payment due within thirty days.')
  const altered = await documentWith('Payment due within five days.')
  const template = await app.command('template.save', {
    title: 'Harbour approved supplier terms', filename: 'supplier.pdf', pdfBase64: approved, fields, roles: [{ role: 'Supplier representative' }],
  })
  for (const width of [1440, 390]) {
    const signer = { name: 'Mara Quinn', email: `mara-${width}@clients.example` }
    const title = `Harbour supplier ${width}`
    const { id } = await app.command('envelope.prepare', { title, filename: 'supplier.pdf', pdfBase64: altered, fields, signers: [signer] })
    const browser = await app.browser.newContext({ viewport: { width, height: 900 } })
    await browser.addCookies([app.ownerCookie()])
    const page = await browser.newPage()
    await page.goto(app.origin + '/app')
    await page.getByRole('row', { name: new RegExp(title) }).click()
    const detail = page.getByRole('region', { name: title, exact: true })
    const proof = detail.getByRole('region', { name: 'Revision verification' })
    const pin = proof.getByRole('button', { name: 'Pin approved revision and signers' })
    await tabTo(page, pin)
    await page.keyboard.press('Enter')
    await proof.getByLabel('Published template revision').selectOption(template.id)
    await proof.getByLabel('Legal entity').fill('Harbour Ltd')
    assert.equal(await proof.getByLabel('Approved email for Supplier representative').inputValue(), signer.email)
    const attest = proof.getByRole('checkbox', { name: /these signers are authorized/i })
    await attest.check()
    await axe(page, `AGENT-004 pin form at ${width}px`)
    await proof.getByRole('button', { name: 'Pin revision and roster' }).click()
    await proof.getByText('Harbour approved supplier terms · version 1 · Harbour Ltd').waitFor()
    await detail.getByRole('checkbox', { name: /I reviewed this envelope/ }).check()
    await detail.getByRole('button', { name: 'Approve and invite first recipient' }).click()
    await detail.getByRole('alert').filter({ hasText: /Page 2 differs.*five days/ }).waitFor()
    assert.equal(app.mail(signer.email, 'Please sign:'), undefined)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    await app.command('envelope.update', { id, title, filename: 'supplier.pdf', pdfBase64: approved, fields, signers: [signer] })
    await app.command('envelope.approve', { id, eligible: true })
    const replacement = { name: 'Robin Stone', email: `robin-${width}@clients.example` }
    await app.command('envelope.correct', { id, signers: [replacement] })
    const signing = await app.verify(replacement.email)
    await app.call(signing.path + '/sign', { body: { values: { signature: replacement.name }, consent: true, commandId: crypto.randomUUID() }, cookie: signing.cookie })
    await page.reload()
    await page.getByRole('row', { name: new RegExp(title) }).click()
    await proof.getByRole('status').filter({ hasText: /Handoff held.*Supplier representative.*Harbour Ltd/ }).waitFor()
    assert.equal(await detail.getByRole('link', { name: 'Handoff manifest' }).count(), 0)
    await detail.getByRole('link', { name: 'Executed PDF' }).waitFor()
    await detail.getByRole('link', { name: 'Certificate' }).waitFor()
    await axe(page, `AGENT-004 held completion at ${width}px`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await browser.close()
  }
  console.log('AGENT-004 revision pin, page-two refusal and held completion passed at 1440 and 390 pixels.')
} finally { await app.close() }
