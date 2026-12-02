import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const app = await startInkwellWithMail()
try {
  const brands = [
    { name: 'Harbour & Co.', slug: 'harbour', primary: '#183459', secondary: '#c0862d', sender: 'Harbour Agreements', footer: 'Harbour <Contracts>\nPort office' },
    { name: 'Juniper Studio', slug: 'juniper', primary: '#f3d9ee', secondary: '#38794c', sender: 'Juniper Agreements', footer: 'Juniper Studio\nClient care' },
  ]
  const doc = await PDFDocument.create()
  doc.addPage([612, 792])
  const pdfBase64 = Buffer.from(await doc.save()).toString('base64')
  const operator = await app.browser.newContext()
  await operator.addCookies([app.ownerCookie()])
  const settings = await operator.newPage()
  await settings.goto(app.origin + '/app')
  await settings.getByRole('button', { name: 'Settings', exact: true }).click()
  const panel = settings.getByRole('region', { name: 'Signing brands' })
  for (const brand of brands) {
    brand.logo = `https://images.${brand.slug}.example/logo.png`
    brand.reply = `contracts@${brand.slug}.example`
    brand.domain = `mail.${brand.slug}.example`
    await panel.getByLabel('Brand to edit').selectOption({ label: 'New brand' })
    await panel.getByLabel('Brand name').fill(brand.name)
    await panel.getByLabel('Public HTTPS logo URL').fill(brand.logo)
    await panel.getByLabel('Primary color').fill(brand.primary)
    await panel.getByLabel('Secondary color').fill(brand.secondary)
    await panel.getByLabel('Sender display name').fill(brand.sender)
    await panel.getByLabel('Reply-to address').fill(brand.reply)
    await panel.getByLabel('Sending domain').fill(brand.domain)
    await panel.getByLabel('Email footer').fill(brand.footer)
    await panel.getByRole('button', { name: 'Save brand' }).click()
    await expect(panel.getByLabel('Brand to edit').locator('option:checked')).toHaveText(brand.name)
    brand.title = `${brand.name} services agreement`
    await app.command('template.save', {
      title: brand.title, filename: 'agreement.pdf', pdfBase64, roles: [{ role: 'Client' }],
      fields: [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }],
    })
  }
  const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(', ') + ')'
  for (const [index, brand] of brands.entries()) {
    await settings.getByRole('button', { name: 'Templates', exact: true }).click()
    await settings.getByRole('button', { name: `Brand ${brand.title}` }).click()
    const assignment = settings.getByRole('form', { name: `Signing brand for ${brand.title}` })
    await assignment.getByLabel('Signing brand').selectOption({ label: brand.name })
    await assignment.getByRole('button', { name: 'Save assignment' }).click()
    await expect(assignment).toHaveCount(0)

    const email = `client-${brand.slug}@clients.example`
    await settings.getByRole('button', { name: `Use ${brand.title}`, exact: true }).click()
    await settings.getByLabel('Client name', { exact: true }).fill('Mara Quinn')
    await settings.getByLabel('Client email', { exact: true }).fill(email)
    await settings.getByRole('button', { name: 'Prepare to send', exact: true }).click()
    const detail = settings.getByRole('region', { name: brand.title, exact: true })
    await detail.getByLabel(/confirm it is eligible for electronic signature/).check()
    await detail.getByRole('button', { name: 'Approve and invite first recipient', exact: true }).click()
    await detail.getByText('Invited, awaiting signature', { exact: true }).waitFor()
    const mail = app.mail(email, 'Please sign:')
    assert.ok(mail, 'the invitation reached the local mail edge')
    assert.equal(mail.from, `${brand.sender} <inkwell@${brand.domain}>`)
    assert.equal(mail.reply_to, brand.reply)
    assert.ok(mail.text.startsWith(brand.name + '\n\n'))
    assert.ok(mail.text.endsWith(brand.footer))
    assert.ok(mail.html.includes(`src="${brand.logo}"`))
    assert.ok(mail.html.includes(`background-color:${brand.primary}`))
    assert.ok(mail.html.includes(`border-top:6px solid ${brand.secondary}`))
    assert.ok(mail.html.includes(index ? 'Juniper Studio<br>Client care' : 'Harbour &lt;Contracts&gt;<br>Port office'))
    const other = brands[1 - index]
    assert.ok(!mail.html.includes(other.logo) && !mail.html.includes(other.primary))

    const width = index ? 390 : 1440
    const recipient = await app.browser.newPage({ viewport: { width, height: 900 } })
    let referrer
    await recipient.route(brand.logo, async route => {
      referrer = route.request().headers().referer
      const body = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKfsAAAAASUVORK5CYII=', 'base64')
      await route.fulfill({ contentType: 'image/png', body })
    })
    const link = mail.text.match(/http:\/\/[^\s]+\/sign\/[a-f0-9]{64}/)?.[0]
    assert.ok(link, 'the invitation includes a signing link')
    await recipient.goto(link)
    const header = recipient.locator('.iw-signer .iw-header')
    await expect(header.getByText(brand.name, { exact: true })).toBeVisible()
    await expect(header.locator('img')).toHaveAttribute('src', brand.logo)
    await expect.poll(() => header.locator('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
    assert.equal(referrer, undefined, 'the external logo request omits the signing link')
    await expect(header).toHaveCSS('border-bottom-color', rgb(brand.secondary))
    await expect(recipient.getByRole('button', { name: 'Email me a code' })).toHaveCSS('background-color', rgb(brand.primary))
    await expect(header.getByText(other.name, { exact: true })).toHaveCount(0)
    const codeButton = recipient.getByRole('button', { name: 'Email me a code' })
    for (const colorScheme of ['light', 'dark']) {
      await recipient.emulateMedia({ colorScheme })
      await axe(recipient, `SIGNX-006 verification ${colorScheme} ${width}`)
    }
    await codeButton.click()
    const codeInput = recipient.getByLabel('Verification code')
    await expect(codeInput).toBeVisible()
    const code = app.mail(email, 'Your Inkwell verification code')?.text.match(/\b\d{6}\b/)?.[0]
    assert.ok(code, 'the recipient received a verification code')
    await codeInput.fill(code)
    await recipient.getByRole('button', { name: 'Verify code' }).click()
    await recipient.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
    await recipient.getByRole('button', { name: 'Agree and continue' }).click()
    const signature = recipient.getByRole('textbox', { name: 'Signature Page 1 · signature' })
    await signature.fill('Mara Quinn')
    const sign = recipient.getByRole('button', { name: 'Sign document', exact: true })
    await expect(sign).toHaveCSS('background-color', rgb(brand.primary))
    await expect(header.getByText(brand.name, { exact: true })).toBeVisible()
    for (const colorScheme of ['light', 'dark']) {
      await recipient.emulateMedia({ colorScheme })
      await axe(recipient, `SIGNX-006 signing ${colorScheme} ${width}`)
    }
    await recipient.getByRole('checkbox', { name: /consent to electronic signatures/ }).check()
    await sign.click()
    await expect(recipient.getByRole('heading', { name: 'All signatures are complete.' })).toBeVisible()
    await recipient.close()
    await detail.getByRole('button', { name: 'Close', exact: true }).first().click()
  }
  await operator.close()
  console.log('SIGNX-006 sent and signed from two branded templates through the app with mail and accessibility checks')
} finally {
  await app.close()
}
