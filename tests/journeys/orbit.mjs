import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { deal, orbitFixture } from '../orbit-edge.mjs'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'
import { screenshots } from './worker.mjs'

const orbit = await orbitFixture()
let app
try {
  app = await startInkwellWithMail(orbit)
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const title = 'Supply agreement'
  const template = await app.command('template.save', {
    title, filename: 'supply.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: [{ role: 'Client' }],
    fields: [
      { id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .6, width: .5, height: .05 },
      { id: 'amount', label: 'Contract value', type: 'number', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .05 },
    ],
  })

  for (const width of [1440, 390]) {
    const context = await app.browser.newContext({ viewport: { width, height: 844 } })
    await context.addCookies([app.ownerCookie()])
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    await page.goto(app.origin + '/app')
    await page.getByRole('button', { name: width === 1440 ? 'Settings' : 'Templates', exact: true }).click()
    await page.getByRole('button', { name: 'Prepare from Orbit', exact: true }).click()
    await page.getByLabel('Orbit deal', { exact: true }).selectOption(deal.id)
    await page.getByLabel('Agreement template', { exact: true }).selectOption(template.id)
    await page.getByRole('button', { name: 'Continue to field mapping' }).click()
    await page.getByLabel('Client name').fill('Mara Quinn')
    const email = `mara.${width}@clients.example`
    await page.getByLabel('Client email').fill(email)
    await page.getByLabel('Orbit source for Contract value').selectOption('value_cents')
    await expect(page.getByLabel('Read-only for recipients')).toBeChecked()
    const prepare = page.getByRole('button', { name: 'Prepare Orbit draft', exact: true })
    await expect(prepare).toBeDisabled()
    await page.getByRole('checkbox', { name: /I authorize Inkwell to read this Orbit deal/ }).check()
    await axe(page, `Orbit field mapping at ${width}`)
    await prepare.click()

    const review = page.getByRole('region', { name: 'Orbit values', exact: true })
    await expect(review).toContainText('48600.25')
    await expect(review).toContainText('Orbit deal deal-42.value_cents')
    await expect(review).toContainText('Read-only for recipients')
    await expect(page.getByText('Nothing is sent until a person approves it.')).toBeVisible()
    assert.equal(app.mail(email, 'Please sign:'), undefined)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Orbit review fits at ${width}`)
    await axe(page, `Orbit draft review at ${width}`)
    await context.close()
  }
  console.log('Orbit launcher and draft review at 1440 and 390 pixels')
} catch (error) {
  if (app) await screenshots(app.browser, 'inkwell-orbit-failed')
  throw error
} finally {
  await app?.close()
  await orbit.close()
}
