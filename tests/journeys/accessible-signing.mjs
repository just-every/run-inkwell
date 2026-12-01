// SIGNX-003 journey: accessible preparation and signing in a real browser against the emitted Worker.
// 1. axe-core's WCAG 2.0, 2.1 and 2.2 A and AA rules find no serious or critical violation on the preparation page and
//    each signing step (code, disclosure, fields), in the light and dark themes at 1440 and 390 pixels.
// 2. Keyboard only: the owner prepares and approves an envelope and the signer signs it with Tab, Enter, Space, arrows
//    and typing; every control reached shows a visible focus indicator.
// 3. Screen reader: a second signer completes an envelope by roles and accessible names alone, and the browser's
//    accessibility tree gives every field its label, page, required state and value, and the consent its checked state.
// 4. 200% zoom: a 1440 by 900 screen at 200% (720 by 450 CSS pixels at 2x) shows preparation and signing without
//    sideways scrolling.
// DELIV-008's activity feed and notification settings join the scan above.
// PREP-005's field editing (place on a page or thumbnail, drag, resize, duplicate, align, reassign) joins the scan and
// the keyboard-only pass with the same checks (./a11y.mjs) in tests/journeys/field-placement.mjs.
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { screenshots, startInkwell } from './worker.mjs'
import { axe, tabTo } from './a11y.mjs'

const { origin, ownerCookie, command, browser, close } = await startInkwell()
const pdfBytes = async () => { const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica); for (let n = 1; n <= 2; n++) pdf.addPage([612, 792]).drawText(`Harbour access agreement, page ${n} of 2`, { x: 72, y: 720, size: 18, font }); return Buffer.from(await pdf.save()) }
const fields = [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .4, width: .4, height: .06 }, { id: 'role', label: 'Job title', type: 'text', signer: 0, page: 1, x: .1, y: .3, width: .4, height: .05 }]
const prepare = async (title, signer) => { const { id } = await command('envelope.prepare', { title, filename: 'access.pdf', pdfBase64: (await pdfBytes()).toString('base64'), signers: [signer], fields }); return { id, invitation: (await command('envelope.approve', { id, eligible: true })).invitations[0] } }
const noSideways = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)

try {
  // 1. Automated scan of every signing step and the preparation page, in both themes at both widths.
  let minor = 0
  // TMPL-001's screens are preparation too: a template's own prepare screen and the form that sends from it.
  await command('template.save', { title: 'Scan template', filename: 'access.pdf', pdfBase64: (await pdfBytes()).toString('base64'), roles: [{ role: 'Client' }], fields: [fields[0]] })
  for (const colorScheme of ['light', 'dark']) for (const [width, height] of [[1440, 900], [390, 844]]) {
    const label = `${colorScheme} ${width}`
    for (const language of ['en', 'es']) {
      const spanish = language === 'es', name = `${label} ${language}`
      const { invitation } = await prepare(`Scan ${name}`, { name: 'Priya Shah', email: 'priya@harbour.example', language })
      const signer = await browser.newContext({ viewport: { width, height }, colorScheme }), page = await signer.newPage()
      const code = page.getByLabel(spanish ? 'Código de verificación' : 'Verification code')
      const verify = page.getByRole('button', { name: spanish ? 'Verificar código' : 'Verify code' })
      const agree = page.getByRole('checkbox', { name: spanish ? /He leído el aviso/ : /I have read the electronic record/ })
      const continueButton = page.getByRole('button', { name: spanish ? 'Aceptar y continuar' : 'Agree and continue' })
      await page.goto(invitation.url)
      await code.waitFor(); minor += await axe(page, `${name} verification`)
      await code.fill(invitation.code); await verify.click()
      await continueButton.waitFor(); minor += await axe(page, `${name} disclosure`)
      await agree.check(); await continueButton.click()
      await page.locator('.iw-pdf-page[data-rendered]').first().waitFor(); minor += await axe(page, `${name} signing`)
      assert.ok(await noSideways(page), `${name} signing fits the viewport`)
      await signer.close()
    }
    const operator = await browser.newContext({ viewport: { width, height }, colorScheme }); await operator.addCookies([ownerCookie()])
    const app = await operator.newPage(); await app.goto(`${origin}/app`); await app.getByRole('button', { name: 'New envelope' }).click()
    await app.getByLabel('PDF or Word document').setInputFiles({ name: 'access.pdf', mimeType: 'application/pdf', buffer: await pdfBytes() })
    await app.getByRole('button', { name: /Place field on page 1/ }).waitFor(); minor += await axe(app, `${label} preparation`)
    await app.getByRole('button', { name: 'Templates' }).click(); await app.getByRole('button', { name: 'New template' }).click()
    await app.getByLabel('PDF or Word document').setInputFiles({ name: 'access.pdf', mimeType: 'application/pdf', buffer: await pdfBytes() })
    await app.getByRole('button', { name: /Place field on page 1/ }).waitFor(); minor += await axe(app, `${label} template preparation`)
    await app.getByRole('button', { name: 'Cancel' }).click(); await app.getByRole('button', { name: 'Use Scan template' }).click()
    await app.getByRole('heading', { name: 'Send Scan template' }).waitFor(); minor += await axe(app, `${label} template send`)
    // DELIV-008's screens: the activity feed (the signer's view above is in it) and the notification choices.
    await app.getByRole('button', { name: 'Activity' }).click(); await app.getByText(`Scan ${label}`).first().waitFor(); minor += await axe(app, `${label} activity`)
    await app.getByRole('button', { name: 'Settings' }).click(); await app.getByRole('checkbox', { name: 'Declined by Email' }).waitFor(); minor += await axe(app, `${label} notification settings`)
    await operator.close()
  }
  console.log(`SIGNX-003 scan: no serious or critical WCAG 2.2 A/AA violation on preparation and English and Spanish signing (light and dark, 1440 and 390; ${minor} minor or moderate)`)

  // 2. Keyboard only, from an empty preparation form to a completed envelope.
  for (const language of ['en', 'es']) {
    const spanish = language === 'es'
    const owner = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await owner.addCookies([ownerCookie()])
    const app = await owner.newPage(); await app.goto(`${origin}/app`)
    await tabTo(app, app.getByRole('button', { name: 'New envelope' }))
    // Preparation loads its settings asynchronously and disables the file input meanwhile.
    const settingsLoaded = Promise.all(['freeform-policy', 'envelope-defaults'].map(name =>
      app.waitForResponse(response => response.url().endsWith(`/api/inkwell/${name}`)).then(response => response.finished())))
    await app.keyboard.press('Enter'); await settingsLoaded
    await tabTo(app, app.getByLabel('Envelope title')); await app.keyboard.type(`Keyboard access agreement (${language})`)
    const fileInput = app.getByLabel('PDF or Word document')
    await expect(fileInput).toBeEnabled(); await tabTo(app, fileInput); await expect(fileInput).toBeFocused()
    await expect(fileInput).toBeEnabled()
    const [chooser] = await Promise.all([app.waitForEvent('filechooser'), app.keyboard.press('Space')])
    await chooser.setFiles({ name: 'access.pdf', mimeType: 'application/pdf', buffer: await pdfBytes() })
    await tabTo(app, app.getByLabel('Recipient 1 name')); await app.keyboard.type('Kai Morgan')
    await tabTo(app, app.getByLabel('Recipient 1 email')); await app.keyboard.type('kai@harbour.example')
    const preference = app.getByRole('combobox', { name: 'Recipient 1 language' })
    await tabTo(app, preference)
    if (spanish) await app.keyboard.press('ArrowDown')
    await expect(preference).toHaveValue(language)
    await tabTo(app, app.getByRole('button', { name: 'Remove recipient 2' })); await app.keyboard.press('Enter')
    await tabTo(app, app.getByRole('button', { name: /Place field on page 1/ })); await app.keyboard.press('Enter')
    await tabTo(app, app.getByLabel('Field type')); await app.keyboard.press('t')
    assert.equal(await app.getByLabel('Field type').inputValue(), 'text')
    await tabTo(app, app.getByRole('button', { name: /Place field on page 2/ })); await app.keyboard.press('Enter')
    await tabTo(app, app.getByRole('button', { name: 'Save prepared envelope' })); await app.keyboard.press('Enter')
    const eligible = app.getByRole('checkbox', { name: /I reviewed this envelope/ }); await eligible.waitFor()
    await tabTo(app, eligible); await app.keyboard.press('Space')
    await tabTo(app, app.getByRole('button', { name: 'Approve and invite first recipient' })); await app.keyboard.press('Enter')
    const link = app.locator('.iw-invitation-link a'); await link.waitFor()
    const url = await link.getAttribute('href'), code = (await app.getByText(/Verification code: \d{6}/).textContent()).match(/\d{6}/)[0]
    await owner.close()
    const kai = await browser.newContext({ viewport: { width: 1440, height: 900 } }), sign = await kai.newPage(); await sign.goto(url)
    await sign.getByLabel(spanish ? 'Código de verificación' : 'Verification code').waitFor()
    await tabTo(sign, sign.getByLabel(spanish ? 'Código de verificación' : 'Verification code')); await sign.keyboard.type(code); await sign.keyboard.press('Enter')
    const agree = sign.getByRole('checkbox', { name: spanish ? /He leído el aviso/ : /I have read the electronic record/ }); await agree.waitFor()
    await tabTo(sign, agree); await sign.keyboard.press('Space')
    await tabTo(sign, sign.getByRole('button', { name: spanish ? 'Aceptar y continuar' : 'Agree and continue', exact: true })); await sign.keyboard.press('Enter')
    const start = sign.getByRole('group', { name: spanish ? 'Firma guiada' : 'Guided signing' }).getByRole('button', { name: spanish ? 'Empezar' : 'Start' }); await start.waitFor()
    await tabTo(sign, start); await sign.keyboard.press('Enter')
    await sign.keyboard.type('Kai Morgan'); await sign.keyboard.press('Enter')
    await sign.keyboard.type('Harbour master'); await sign.keyboard.press('Enter')
    // After the last field, Next puts focus on the consent.
    await sign.waitForFunction(() => document.activeElement?.id === 'iw-consent'); await sign.keyboard.press('Space')
    await tabTo(sign, sign.getByRole('button', { name: spanish ? 'Firmar documento' : 'Sign document' })); await sign.keyboard.press('Enter')
    await sign.getByRole('heading', { name: spanish ? 'Se han completado todas las firmas.' : 'All signatures are complete.' }).waitFor()
    await kai.close()
    console.log(`SIGNX-003 keyboard (${language}): prepared, approved and signed with visible keyboard focus`)
  }

  // 3. Screen reader: the accessibility tree a screen reader reads, and only roles and names to act.
  for (const language of ['en', 'es']) {
    const spanish = language === 'es'
    const { invitation } = await prepare(`Screen reader access agreement (${language})`, { name: 'Lena Ortiz', email: 'lena@harbour.example' })
    const lena = await browser.newContext({ viewport: { width: 1440, height: 900 } }), reader = await lena.newPage(), cdp = await lena.newCDPSession(reader)
    const tree = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n => !n.ignored)
    const prop = (node, name) => node.properties?.find(p => p.name === name)?.value.value
    await reader.goto(invitation.url)
    if (spanish) await reader.getByRole('combobox', { name: 'Signing language' }).selectOption('es')
    const pickerName = spanish ? 'Idioma de firma' : 'Signing language'
    await expect(reader.getByRole('combobox', { name: pickerName })).toHaveValue(language)
    assert.ok((await tree()).some(n => n.role?.value === 'combobox' && n.name?.value === pickerName), 'the language picker is named in the accessibility tree')
    await expect(reader.locator('.iw-signer')).toHaveAttribute('lang', language)
    const codeInput = reader.getByRole('textbox', { name: spanish ? 'Código de verificación' : 'Verification code' })
    const verifyCode = reader.getByRole('button', { name: spanish ? 'Verificar código' : 'Verify code' })
    await codeInput.fill(invitation.code === '000000' ? '111111' : '000000')
    await verifyCode.click()
    const incorrectCode = spanish ? 'El código de verificación es incorrecto.' : 'The verification code is incorrect.'
    await expect(reader.getByRole('alert')).toHaveText(incorrectCode)
    assert.ok((await tree()).some(n => n.role?.value === 'StaticText' && n.name?.value === incorrectCode), 'the localized verification error is in the accessibility tree')
    await codeInput.fill(invitation.code)
    await verifyCode.click()
    await reader.getByRole('checkbox', { name: spanish ? /He leído el aviso/ : /I have read the electronic record/ }).check(); await reader.getByRole('button', { name: spanish ? 'Aceptar y continuar' : 'Agree and continue' }).click()
    const form = reader.getByRole('heading', { name: spanish ? 'Sus campos' : 'Your fields' }); await form.waitFor()
    // Every field: its label, page and type in its name, and required; the progress count is a live status.
    const fieldName = field => spanish
      ? `${field.label} Página ${field.page + 1} · ${field.type === 'signature' ? 'firma' : 'texto'}`
      : `${field.label} Page ${field.page + 1} · ${field.type}`
    const entries = (await tree()).filter(n => n.role?.value === 'textbox' && fields.some(f => n.name?.value.startsWith(f.label)))
    for (const field of fields) {
      const node = entries.find(n => n.name.value === fieldName(field))
      assert.ok(node, `the accessibility tree names ${field.label} with its page and type`)
      assert.equal(prop(node, 'required'), true, `${field.label} is announced as required`)
    }
    assert.equal(await reader.getByRole('group', { name: spanish ? 'Firma guiada' : 'Guided signing' }).getByRole('status').filter({ hasText: spanish ? '0 de 2 campos obligatorios completos · faltan 2' : '0 of 2 required fields complete · 2 left' }).count(), 1, 'the count is a live status')
    await reader.getByRole('textbox', { name: fieldName(fields[0]) }).fill('Lena Ortiz')
    await reader.getByRole('textbox', { name: fieldName(fields[1]) }).fill('Dock supervisor')
    await reader.getByRole('group', { name: spanish ? 'Firma guiada' : 'Guided signing' }).getByRole('status').filter({ hasText: spanish ? '2 campos obligatorios completos' : 'All 2 required fields complete' }).waitFor()
    const filled = (await tree()).filter(n => n.role?.value === 'textbox' && n.name?.value === fieldName(fields[0]))
    assert.ok(filled.length && filled.every(n => n.value?.value === 'Lena Ortiz'), 'the entered value is announced with the field')
    assert.ok((await tree()).some(n => n.role?.value === 'radio' && n.name?.value.startsWith('Lena Ortiz') && prop(n, 'checked') === 'true'), 'the adopted signature style is announced as selected')
    const consentName = spanish ? /consentimiento para firmar electrónicamente/ : /consent to electronic signatures/
    const consent = reader.getByRole('checkbox', { name: consentName }); await consent.check()
    assert.ok((await tree()).some(n => n.role?.value === 'checkbox' && consentName.test(n.name?.value) && prop(n, 'checked') === 'true'), 'the consent is announced as checked')
    await reader.getByRole('button', { name: spanish ? 'Firmar documento' : 'Sign document' }).click()
    await reader.getByRole('heading', { name: spanish ? 'Se han completado todas las firmas.' : 'All signatures are complete.' }).waitFor()
    assert.ok(await reader.getByRole('link', { name: spanish ? 'Descargar PDF firmado' : 'Download executed PDF' }).isVisible())
    await lena.close()
    console.log(`SIGNX-003 screen reader (${language}): signed by roles and names with field states and values in the accessibility tree`)
  }

  // 4. 200% zoom on a 1440 by 900 screen.
  const zoom = { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 }
  const { invitation: zoomed } = await prepare('Zoomed access agreement', { name: 'Ade Bello', email: 'ade@harbour.example' })
  const zoomSigner = await browser.newContext(zoom), page = await zoomSigner.newPage(); await page.goto(zoomed.url)
  await page.getByLabel('Verification code').fill(zoomed.code); await page.getByRole('button', { name: 'Verify code' }).click()
  await page.getByRole('checkbox', { name: /I have read the electronic record/ }).check(); assert.ok(await noSideways(page), 'the disclosure fits at 200%')
  await page.getByRole('button', { name: 'Agree and continue' }).click(); await page.locator('.iw-pdf-page').first().waitFor()
  await page.evaluate(() => scrollTo(0, 0)); await page.locator('.iw-pdf-page[data-rendered]').first().waitFor()
  assert.ok(await noSideways(page), 'signing fits at 200%')
  await page.getByRole('button', { name: 'Sign document' }).scrollIntoViewIfNeeded(); assert.ok(await page.getByRole('button', { name: 'Sign document' }).isVisible())
  const zoomOwner = await browser.newContext(zoom); await zoomOwner.addCookies([ownerCookie()])
  const prep = await zoomOwner.newPage(); await prep.goto(`${origin}/app`); await prep.getByRole('button', { name: 'New envelope' }).click()
  await prep.getByLabel('PDF or Word document').setInputFiles({ name: 'access.pdf', mimeType: 'application/pdf', buffer: await pdfBytes() })
  await prep.getByRole('button', { name: /Place field on page 1/ }).waitFor(); assert.ok(await noSideways(prep), 'preparation fits at 200%')
  await zoomSigner.close(); await zoomOwner.close()
  console.log('SIGNX-003 passed: scan, keyboard-only, screen-reader and 200% zoom journeys')
} catch (error) {
  await screenshots(browser, 'signx-003-failure')
  throw error
} finally {
  await close()
}
