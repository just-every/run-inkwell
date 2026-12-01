// PREP-003, PREP-005 and SIGNX-001/003 on the built Worker.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe, tabTo } from './a11y.mjs'
import { screenshots, startInkwell } from './worker.mjs'

const app = await startInkwell()
const pdf = await PDFDocument.create()
pdf.addPage([612, 792])
const bytes = Buffer.from(await pdf.save())
const original = { name: 'agreement.pdf', mimeType: 'application/pdf', buffer: bytes }
const attachment = { ...original, name: 'evidence.pdf' }
const photo = { name: 'evidence.jpg', mimeType: 'image/jpeg', buffer: await readFile(new URL('../fixtures/signature.jpg', import.meta.url)) }

async function openSigner(viewport, invitation) {
  const context = await app.browser.newContext({ viewport })
  const page = await context.newPage()
  await page.goto(invitation.url)
  await page.getByRole('textbox', { name: 'Verification code' }).fill(invitation.code)
  await page.getByRole('button', { name: 'Verify code' }).click()
  await page.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
  await page.getByRole('button', { name: 'Agree and continue' }).click()
  await page.getByRole('heading', { name: 'Your fields' }).waitFor()
  return { context, page, api: '/api' + new URL(invitation.url).pathname }
}

const records = []
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const owner = await app.browser.newContext({ viewport })
    await owner.addCookies([app.ownerCookie()])
    const prep = await owner.newPage(), title = `Support agreement ${viewport.width}`
    await prep.goto(app.origin + '/app')
    await prep.getByRole('button', { name: 'New envelope' }).click()
    await prep.getByLabel('Envelope title').fill(title)
    await prep.getByLabel('Fixed PDF document').setInputFiles(original)
    for (const [i, name] of ['Mara Quinn', 'Theo Park'].entries()) {
      await prep.getByLabel(`Recipient ${i + 1} name`).fill(name)
      await prep.getByLabel(`Recipient ${i + 1} email`).fill(`${name.split(' ')[0].toLowerCase()}@harbour.example`)
    }
    const sheet = prep.getByRole('button', { name: /^Place field on page 1/ })
    await sheet.press('Enter')
    for (const [i, label] of ['Proof of eligibility', 'Additional evidence'].entries()) {
      await prep.getByLabel('Field type').selectOption('attachment')
      await prep.getByLabel('Field label', { exact: true }).fill(label)
      await sheet.press('Enter')
      const select = prep.getByRole('checkbox', { name: new RegExp(`^Select field ${i + 2}: ${label}`) })
      await select.press('Enter')
      await expect(prep.getByLabel('Type of the selected field')).toHaveValue('attachment')
      if (i === 1) await prep.getByRole('checkbox', { name: 'Required when shown' }).uncheck()
      await prep.getByRole('button', { name: 'Clear selection' }).click()
    }
    await prep.locator('.iw-field-tools').getByLabel(/^Recipient/).first().selectOption('1')
    await prep.getByLabel('Field type').selectOption('signature')
    await sheet.press('Enter')
    for (const colorScheme of ['light', 'dark']) {
      await prep.emulateMedia({ colorScheme })
      await axe(prep, `${viewport.width} ${colorScheme} attachment preparation`)
    }
    await prep.getByRole('button', { name: 'Save prepared envelope' }).click()
    await prep.getByRole('checkbox', { name: /I reviewed this envelope/ }).waitFor()
    const list = await (await owner.request.get(`${app.origin}/api/inkwell/envelopes?q=${encodeURIComponent(title)}`)).json()
    const envelope = list.envelopes.find(item => item.title === title)
    const { envelope: prepared } = await (await owner.request.get(`${app.origin}/api/inkwell/envelopes/${envelope.id}`)).json()
    const proof = prepared.fields.find(field => field.label === 'Proof of eligibility')
    const optional = prepared.fields.find(field => field.label === 'Additional evidence')
    assert.equal(optional.required, false)
    const record = `/api/inkwell/envelopes/${envelope.id}/attachments/${proof.id}`
    records.push(record)
    const { invitations: [invite] } = await app.command('envelope.approve', { id: envelope.id, eligible: true })

    const { context, page, api } = await openSigner(viewport, invite)
    const fields = page.locator('.iw-sign-fields'), guide = page.getByRole('group', { name: 'Guided signing' })
    const upload = fields.getByLabel(/Proof of eligibility.*attachment/)
    const consent = page.getByRole('checkbox', { name: /consent to electronic signatures/ })
    const sign = page.getByRole('button', { name: 'Sign document', exact: true })
    const cdp = await context.newCDPSession(page)
    const tree = (await cdp.send('Accessibility.getFullAXTree')).nodes.filter(node => !node.ignored)
    assert.ok(tree.some(node => /Proof of eligibility.*Page 1.*attachment.*Required/.test(node.name?.value ?? '')),
      'accessibility tree names the attachment, page, type and requirement')
    await expect(upload).toHaveAttribute('required', '')
    await expect(fields.getByLabel(/Additional evidence.*attachment/)).not.toHaveAttribute('required', '')
    await fields.getByRole('textbox', { name: /^Signature/ }).fill('Mara Quinn')
    await consent.check()
    await sign.click()
    assert.equal(await upload.evaluate(input => input.validity.valueMissing), true)
    await expect(page.getByRole('heading', { name: 'Your fields' })).toBeVisible()
    await expect(guide.getByRole('status')).toContainText('1 left')

    const start = guide.getByRole('button', { name: 'Start' })
    await tabTo(page, start)
    await page.keyboard.press('Enter')
    const guidedUpload = guide.getByLabel(/Proof of eligibility/)
    await expect(guidedUpload).toBeFocused()
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await axe(page, `${viewport.width} ${colorScheme} guided upload`)
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    // Playwright supplies files to the same native input a keyboard or touch user opens.
    await guidedUpload.setInputFiles(photo)
    await expect(guide.getByRole('status').first()).toContainText('All 2 required fields complete')
    await guidedUpload.setInputFiles(attachment)
    await expect(guidedUpload).toBeEnabled()
    await guide.getByRole('button', { name: 'Finish later' }).click()
    await expect(guide.getByText('Saved. Open this same link to finish.')).toBeVisible()
    await page.reload()
    await expect(fields.getByText('Attachment uploaded')).toBeVisible()
    await consent.check()
    await sign.click()
    await expect(page.getByRole('link', { name: 'Download Proof of eligibility' })).toBeVisible()
    const uploaded = await context.request.get(app.origin + api + '/attachments/' + proof.id)
    assert.equal(uploaded.status(), 200)
    assert.deepEqual(await uploaded.body(), bytes)

    const second = await app.command('envelope.invite', { id: envelope.id, signer: 1 })
    const other = await openSigner(viewport, second.invitations[0])
    assert.equal((await other.context.request.get(app.origin + other.api + '/attachments/' + proof.id)).status(), 404)
    await other.page.locator('.iw-sign-fields').getByRole('textbox', { name: /^Signature/ }).fill('Theo Park')
    await other.page.getByRole('checkbox', { name: /consent to electronic signatures/ }).check()
    await other.page.getByRole('button', { name: 'Sign document', exact: true }).click()
    await other.page.getByRole('heading', { name: 'All signatures are complete.' }).waitFor()
    await expect(other.page.getByRole('link', { name: 'Download Proof of eligibility' })).toHaveCount(0)
    assert.equal((await other.context.request.get(app.origin + other.api + '/attachments/' + proof.id)).status(), 404)
    assert.deepEqual(await (await owner.request.get(app.origin + record)).body(), bytes)
    await other.context.close()
    await context.close()
    await owner.close()
  }

  const archive = await (await fetch(app.origin + '/api/inkwell/archive', { headers: { cookie: app.owner } })).json()
  const restored = await startInkwell()
  try {
    const response = await fetch(restored.origin + '/api/inkwell/archive/restore', {
      method: 'POST', headers: { origin: restored.origin, cookie: restored.owner, 'content-type': 'application/json' },
      body: JSON.stringify({ archive }),
    })
    assert.equal(response.status, 200)
    for (const record of records) {
      const result = await fetch(restored.origin + record, { headers: { cookie: restored.owner } })
      assert.equal(result.status, 200)
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes)
    }
  } finally { await restored.close() }
  console.log('PREP-003 desktop and phone: required and optional placement, guided replacement and resume, restricted downloads and restored bytes')
} catch (error) {
  await screenshots(app.browser, 'inkwell-signer-attachments')
  throw error
} finally { await app.close() }
