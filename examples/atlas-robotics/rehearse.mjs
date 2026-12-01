import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { startInkwell } from '../../tests/journeys/worker.mjs'
import branding from './branding.json' with { type: 'json' }
import workspace from './workspace.json' with { type: 'json' }

const { expiryDays, sampleSiteId, template } = workspace
const app = await startInkwell()
try {
  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 } })
  const recipient = await app.browser.newPage({ viewport: { width: 390, height: 844 } })
  // The signer shell is public. This invalid link exercises its branding with no credential.
  await recipient.goto(app.origin + '/sign/example')
  await recipient.getByText(branding.signingLabel, { exact: true }).waitFor()
  assert.equal(await recipient.title(), `${branding.name} · Sign document`)
  assert.equal(await recipient.locator('.iw-brand').textContent(), branding.name)
  assert.equal(await recipient.locator('.iw-brand').evaluate(el => el.style.getPropertyValue('--iw-brand-accent')), branding.primaryColor)
  assert.ok(await recipient.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  await context.addCookies([app.ownerCookie()])
  const page = await context.newPage()
  await page.goto(app.origin + '/app')
  assert.equal(await page.title(), branding.name)
  assert.equal(await page.locator('.iw-brand').textContent(), branding.name)

  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792]).drawText('Synthetic commissioning acceptance')
  const document = {
    filename: 'commissioning.pdf',
    pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    fields: [{ id: 'site-signature', label: 'Site lead signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }],
  }
  const siteLead = { name: 'Mara Quinn', email: 'site-lead@example.test' }
  const before = await app.command('envelope.prepare', {
    ...document,
    title: 'Earlier commissioning request',
    signers: [{ ...siteLead, order: 1 }],
  })
  const readEnvelope = async id => {
    const response = await context.request.get(app.origin + '/api/inkwell/envelopes/' + id)
    assert.equal(response.status(), 200)
    return (await response.json()).envelope
  }
  const earlierExpiry = (await readEnvelope(before.id)).expiresAt

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Default expiry (days)').fill(String(expiryDays))
  const saved = page.waitForResponse(response =>
    response.url().endsWith('/api/inkwell/commands') &&
    response.request().method() === 'POST' &&
    response.request().postDataJSON()?.command === 'account.envelope_defaults')
  await page.getByRole('button', { name: 'Save envelope defaults', exact: true }).click()
  assert.equal((await saved).status(), 200)
  assert.equal((await readEnvelope(before.id)).expiresAt, earlierExpiry)

  await app.command('template.save', { ...document, ...template, roles: [{ role: 'Site lead', order: 1 }] })
  await page.getByRole('button', { name: 'Templates', exact: true }).click()
  const templateRow = page.getByRole('listitem').filter({ hasText: template.title })
  await templateRow.getByRole('button', { name: 'Use', exact: true }).click()
  await page.getByLabel('Site lead name').fill(siteLead.name)
  await page.getByLabel('Site lead email').fill(siteLead.email)
  const [siteField] = template.customFields
  const siteInput = page.getByRole('textbox', { name: siteField.name, exact: true })
  assert.equal(await siteInput.getAttribute('required'), '')
  await siteInput.fill(sampleSiteId)
  const prepared = page.waitForResponse(response =>
    response.url().endsWith('/api/inkwell/commands') &&
    response.request().method() === 'POST' &&
    response.request().postDataJSON()?.command === 'template.use')
  await page.getByRole('button', { name: 'Prepare to send', exact: true }).click()
  const response = await prepared
  assert.equal(response.status(), 200)
  const { id } = (await response.json()).result
  const draft = await readEnvelope(id)
  assert.equal(draft.status, 'prepared')
  assert.equal(draft.subject, template.subject)
  assert.equal(draft.message, template.message)
  assert.equal(Date.parse(draft.expiresAt) - Date.parse(draft.createdAt), expiryDays * 86_400_000)

  const row = page.getByRole('row', { name: new RegExp(template.title) })
  await row.getByText(`${siteField.name}: ${sampleSiteId}`, { exact: true }).waitFor()
  const earlier = page.getByRole('row', { name: /Earlier commissioning request/ })
  const search = page.getByRole('searchbox', { name: 'Search envelopes' })
  await earlier.waitFor()
  await search.fill(sampleSiteId)
  await earlier.waitFor({ state: 'detached' })
  await row.waitFor()
  await search.clear()
  await earlier.waitFor()
  await page.getByLabel('Custom field name', { exact: true }).fill(siteField.name)
  await page.getByLabel('Custom field value', { exact: true }).fill(sampleSiteId)
  await earlier.waitFor({ state: 'detached' })
  const url = await page.getByRole('link', { name: 'Export matching envelopes' }).getAttribute('href')
  const csv = await context.request.get(app.origin + url)
  assert.equal(csv.status(), 200)
  const text = await csv.text()
  assert.ok(text.includes('custom_fields') && text.includes(siteField.name) && text.includes(sampleSiteId))
  assert.ok(!text.includes('Earlier commissioning request'))
  console.log('Atlas Robotics: signer branding, template preparation, list, search, CSV and expiry passed.')
} finally {
  await app.close()
}
