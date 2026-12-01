// BULK-001 through the built Templates screen, with only mail delivery faked.
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const app = await startInkwellWithMail()
try {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792]).drawText('Bulk recipient review')
  const template = await app.command('template.save', {
    title: 'Bulk recipient review', filename: 'review.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: [{ role: 'Customer', order: 1, linkOnly: true }],
    fields: [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .05 }],
  })
  const envelopeCount = async () => (await app.call('/api/inkwell/envelopes', { cookie: app.owner })).value.total
  for (const width of [1440, 390]) {
    const initialEnvelopeCount = await envelopeCount()
    const initialMailCount = app.sent().length
    const emails = [`bulk.first.${width}@clients.example`, `bulk.second.${width}@clients.example`]
    const context = await app.browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, hasTouch: width === 390 })
    try {
      await context.addCookies([app.ownerCookie()])
      const page = await context.newPage()
      page.setDefaultTimeout(20000)
      await page.goto(app.origin + '/app')
      await page.getByRole('button', { name: 'Templates', exact: true }).click()
      const bulk = page.getByRole('region', { name: 'Bulk send', exact: true })
      await bulk.getByLabel('Batch name').fill(`Vendor renewals ${width}`)
      await bulk.getByLabel('Bulk template').selectOption(template.id)
      await bulk.getByLabel('Bulk spreadsheet').setInputFiles({
        name: 'renewals.csv', mimeType: 'text/csv',
        buffer: Buffer.from('name,email\n"First\nVendor",first-bad\nSecond Vendor,second-bad'),
      })
      const previewResponse = page.waitForResponse(r => r.url().includes('/api/inkwell/bulk?') && r.request().method() === 'POST')
      await bulk.getByRole('button', { name: 'Preview batch', exact: true }).click()
      const original = await (await previewResponse).json()
      const preview = bulk.getByRole('region', { name: 'Batch preview' })
      const summary = preview.getByRole('status')
      const approve = preview.getByRole('button', { name: 'Approve batch once' })
      const eligible = preview.getByRole('checkbox', { name: /I confirm eligibility/ })
      await expect(summary).toHaveText('2 rows · 2 invalid · 0 prepared · preview')
      await expect(approve).toBeDisabled()
      assert.equal(app.sent().length, initialMailCount)
      assert.equal(await envelopeCount(), initialEnvelopeCount)

      for (const [i, email] of emails.entries()) {
        const row = i + 1
        await preview.getByRole('button', { name: `Edit row ${row}`, exact: true }).click()
        const editor = preview.getByRole('form', { name: `Edit row ${row}`, exact: true })
        const cell = editor.getByLabel(`Row ${row} recipient email`, { exact: true })
        await expect(cell).toHaveValue(i === 0 ? 'first-bad' : 'second-bad')
        await cell.fill(email)
        if (i === 0) {
          await axe(page, `BULK-001 preview editor ${width}`)
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
          const saveResponse = page.waitForResponse(r => r.url().endsWith('/correct-row') && r.request().method() === 'POST')
          await editor.getByRole('button', { name: `Save row ${row}` }).click()
          const response = await saveResponse
          assert.equal(response.status(), 200)
          const saved = await response.json()
          assert.equal(saved.rows[0].cells.name, 'First\nVendor')
          assert.equal(saved.rows[0].cells.email, email)
          assert.equal(saved.rows[0].valid, false)
          await preview.getByRole('button', { name: `Edit row ${row}`, exact: true }).click()
          await expect(cell).toHaveValue(email)
          await editor.getByLabel('Row 1 recipient name', { exact: true }).fill('First Vendor')
        }
        await expect(approve).toBeDisabled()
        await editor.getByRole('button', { name: `Save row ${row}` }).click()
        await expect(summary).toHaveText(`2 rows · ${1 - i} invalid · 0 prepared · preview`)
        await expect(preview.getByText(email, { exact: false })).toBeVisible()
        if (i === 0) {
          await eligible.check()
          await expect(approve).toBeEnabled()
        } else {
          await expect(eligible).not.toBeChecked()
          await expect(approve).toBeDisabled()
        }
      }

      const path = '/api/inkwell/bulk/' + original.id
      const cookie = app.owner
      await app.call(path + '/approve', { cookie, body: { eligible: true, revision: original.revision }, status: 409 })
      await app.call(path + '/process', { cookie, body: {}, status: 409 })
      assert.equal(app.sent().length, initialMailCount)
      assert.equal(await envelopeCount(), initialEnvelopeCount)

      await eligible.check()
      await approve.click()
      await expect(summary).toHaveText('2 rows · 0 invalid · 2 prepared · approved')
      await expect(preview.getByRole('button', { name: /^Open row / })).toHaveCount(2)
      for (let attempt = 0; attempt < 2; attempt++) await app.call(path + '/process', { cookie, body: {} })
      const { value: approved } = await app.call(path, { cookie })
      assert.equal(approved.revision, original.revision + 3)
      assert.ok(approved.rows.every(r => r.envelopeId && r.status === 'awaiting_signature'))
      assert.equal(new Set(approved.rows.map(r => r.envelopeId)).size, 2)
      for (const [i, row] of approved.rows.entries()) {
        const { value: { envelope } } = await app.call('/api/inkwell/envelopes/' + row.envelopeId, { cookie })
        assert.deepEqual(envelope.signers.map(s => s.email), [emails[i]])
        assert.equal(envelope.signers[0].name, i === 0 ? 'First Vendor' : 'Second Vendor')
        assert.equal(envelope.bulkBatch.id, original.id)
        assert.equal(envelope.bulkBatch.row, i + 1)
      }
      assert.equal(await envelopeCount(), initialEnvelopeCount + 2)
      assert.deepEqual(app.sent().slice(initialMailCount).flatMap(m => m.to).sort(), [...emails].sort())
    } finally {
      await context.close()
    }
  }
  console.log('BULK-001 preview corrections, explicit approval and one envelope and invitation per corrected row passed at 1440 and 390 pixels.')
} finally {
  await app.close()
}
