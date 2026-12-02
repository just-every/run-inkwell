import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'
import { screenshots } from './worker.mjs'

const app = await startInkwellWithMail()
try {
 const pdf = await PDFDocument.create()
 pdf.addPage([612, 792]).drawText('Synthetic services agreement')
 const pdfBase64 = Buffer.from(await pdf.save()).toString('base64')
 const fields = [
  { id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .7, width: .4, height: .06 },
  { id: 'title', label: 'Signing title', type: 'title', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .06 },
 ]
 for (const width of [1440, 390]) {
  const title = `Services agreement ${width}`, stage = `Contract sent ${width}`, recipient = `amy${width}@clients.example`
  const template = await app.command('template.save', { title, filename: 'services.pdf', pdfBase64, roles: [{ role: 'Client', order: 1, accessCode: true }], fields })
  const browser = await app.browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, hasTouch: width === 390 })
  await browser.addCookies([app.ownerCookie()])
  const page = await browser.newPage()
  await page.goto(app.origin + '/app')
  await page.getByRole('button', { name: 'Templates', exact: true }).click()
  await page.getByText('Approve a template for a deal stage', { exact: true }).click()
  await page.getByLabel('Stage to approve').fill(stage)
  await page.getByLabel('Template version').selectOption(template.id)
  await page.getByRole('button', { name: 'Approve stage template' }).click()
  await page.getByRole('status').filter({ hasText: `${title} version 1 approved for ${stage}.` }).waitFor()

  await page.getByRole('button', { name: 'Draft from deal and email' }).click()
  await page.getByLabel('Deal stage', { exact: true }).fill('Unmapped stage')
  await page.getByLabel('Deal reference').fill('HubSpot D-42')
  await page.getByLabel('Deal data').fill(`Client name: Amy Chen\nClient email: ${recipient}\nClient entity: Brightwater Medical`)
  await page.getByLabel('Email reference').fill('Thread M-17')
  await page.getByLabel('Email excerpts (optional)').fill('Client title: Medical Director')
  await page.getByRole('button', { name: 'Prepare draft', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: 'No approved template is available for this deal stage' }).waitFor()
  await page.getByLabel('Deal stage', { exact: true }).fill(stage)
  await page.getByText(`Approved template ${title} · version 1`, { exact: true }).waitFor()
  await page.getByLabel('Client access code').fill('demo-code')
  await axe(page, `AGENT-001 context form ${width}`)
  await page.getByRole('button', { name: 'Prepare draft', exact: true }).press('Enter')

  const detail = page.getByRole('region', { name: title, exact: true })
  const sources = detail.getByRole('region', { name: 'Deal and email sources' })
  await sources.getByText('Brightwater Medical · Supplied deal: HubSpot D-42', { exact: true }).waitFor()
  await sources.getByRole('definition').filter({ hasText: 'Medical Director · Supplied email: Thread M-17' }).first().waitFor()
  assert.equal(app.mail(recipient, 'Please sign:'), undefined)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'draft review fits the viewport')
  await axe(page, `AGENT-001 draft review ${width}`)
  await detail.getByRole('button', { name: 'Edit draft' }).click()
  await page.getByRole('checkbox', { name: /^Select field 2: Signing title/ }).press('Enter')
  assert.equal(await page.getByLabel('Prefill value', { exact: true }).inputValue(), 'Medical Director')
  await page.getByLabel('Prefill value', { exact: true }).fill('Clinical Director')
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await sources.getByText('Clinical Director · Sender edit', { exact: true }).waitFor()
  assert.equal(app.mail(recipient, 'Please sign:'), undefined)
  await detail.getByLabel(/confirm it is eligible for electronic signature/).press('Space')
  await detail.getByRole('button', { name: 'Approve and invite first recipient', exact: true }).press('Enter')
  await sources.waitFor({ state: 'detached' })
  assert.ok(app.mail(recipient, 'Please sign:'))
  await browser.close()
 }
 console.log('AGENT-001 stage selection, visible sources, editable draft and human approval at 1440/390')
} catch (error) {
 await screenshots(app.browser, 'deal-draft')
 throw error
} finally { await app.close() }
