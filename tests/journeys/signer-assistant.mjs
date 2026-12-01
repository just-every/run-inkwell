import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { screenshots, startInkwell } from './worker.mjs'

async function pdf(pages) {
  const document = await PDFDocument.create()
  for (const lines of pages) {
    const page = document.addPage([612, 792])
    lines.forEach((line, index) => page.drawText(line, { x: 54, y: 700 - index * 26, size: 12 }))
  }
  return Buffer.from(await document.save()).toString('base64')
}

const app = await startInkwell()
try {
  const termination = 'What is the termination notice period?'
  const hidden = 'What is the confidential renewal fee?'
  const privateAmount = '$47,321'
  const title = 'Harbour maintenance agreement'
  const signature = { id: 'signature', label: 'Signature', type: 'signature', signer: 0, document: 1, page: 0, x: .12, y: .6, width: .4, height: .05 }
  const { id } = await app.command('envelope.prepare', {
    title,
    documents: [
      { filename: 'internal-renewal.pdf', pdfBase64: await pdf([[`The confidential renewal fee is ${privateAmount}.`]]), mode: 'view', visibleTo: { signers: [1], copies: [] } },
      { filename: 'maintenance.pdf', pdfBase64: await pdf([
        ['Maintenance agreement.', 'Payment terms are Net 30.', 'Termination notice.', 'Support requests are due in 5 business days.'],
        ['4. Termination.', 'Either party may give 30 days of written notice.'],
      ]), mode: 'sign' },
    ],
    signers: [{ name: 'Mara Quinn', email: 'mara@harbour.example', order: 1 }, { name: 'Alex Rivera', email: 'alex@harbour.example', order: 1 }],
    fields: [signature, { ...signature, id: 'date-signed', label: 'Date signed', type: 'date_signed', y: .7 }, { ...signature, id: 'manager-signature', signer: 1, y: .8 }],
  })
  const [invitation, managerInvitation] = (await app.command('envelope.approve', { id, eligible: true })).invitations
  const context = await app.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const assistant = page.getByRole('region', { name: /^(Signer assistant|Asistente de firma)$/ })
  const writes = []
  const questionsOnNetwork = []
  page.on('request', request => {
    const body = request.postData() ?? ''
    if (request.method() === 'POST' && request.url().endsWith('/comments')) writes.push(JSON.parse(body))
    if ([termination, hidden].some(question => body.includes(question) || request.url().includes(encodeURIComponent(question)))) questionsOnNetwork.push(request.method())
  })

  async function openSigning(target, invite) {
    await target.goto(invite.url)
    await target.getByLabel('Verification code').fill(invite.code)
    await expect(target.getByText('Signer assistant', { exact: true })).toHaveCount(0)
    await target.getByRole('button', { name: 'Verify code' }).click()
    await target.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
    await expect(target.getByText('Signer assistant', { exact: true })).toHaveCount(0)
    await target.getByRole('button', { name: 'Agree and continue' }).click()
    await target.locator('.iw-pdf-page[data-rendered]').first().waitFor()
    await target.locator('summary').filter({ hasText: /^Signer assistant$/ }).click()
  }
  async function ask(target, question) {
    await target.getByRole('textbox', { name: 'Ask about the document' }).fill(question)
    await target.getByRole('button', { name: 'Ask privately' }).click()
  }

  await openSigning(page, invitation)
  await expect(page.getByRole('group', { name: 'Document page 2' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Document page 3' })).toHaveCount(0)
  await expect(page.getByText('internal-renewal.pdf', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Enter your full name, then choose how to adopt your signature.', { exact: true })).toBeVisible()
  await page.getByLabel('Language / Idioma').selectOption('es')
  await expect(page.getByText('Escribe tu nombre completo y elige cómo adoptar tu firma.', { exact: true })).toBeVisible()
  await page.getByLabel('Campo que quieres entender').selectOption('date-signed')
  await expect(page.getByText('La fecha de firma se completa automáticamente cuando firmas.', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Pregunta sobre el documento' }).fill('¿Cuál es el plazo de preaviso para rescindir el contrato?')
  await page.getByRole('button', { name: 'Preguntar en privado' }).click()
  await expect(assistant.getByRole('link', { name: 'Página 2', exact: true })).toBeVisible()
  await page.getByLabel('Language / Idioma').selectOption('en')

  await ask(page, "What does 'net 30' mean?")
  await expect(assistant.getByText('“Net 30” means payment is due within 30 days.', { exact: true })).toBeVisible()
  await ask(page, hidden)
  await expect(assistant.getByText('I couldn’t find an answer in the text of the documents you can see.', { exact: true })).toBeVisible()
  await expect(assistant.getByText(privateAmount)).toHaveCount(0)
  await ask(page, 'Please sign the document for me.')
  await expect(assistant.getByText('I can’t fill fields, submit the document, or sign for you.', { exact: true })).toBeVisible()
  await ask(page, 'Should I sign this agreement?')
  await expect(assistant.getByText('I can show you what the document says. I can’t give legal advice.', { exact: true })).toBeVisible()
  await expect(page.locator('.iw-sign-fields').getByRole('textbox', { name: 'Signature' })).toHaveValue('')
  await ask(page, termination)
  const citation = assistant.getByRole('link', { name: 'Page 2', exact: true })
  await expect(citation).toHaveAttribute('href', '#iw-document-page-2')
  await expect(assistant.locator('blockquote')).toContainText('Termination.')
  await expect(assistant.locator('blockquote')).toContainText('30 days of written notice')
  await expect(assistant.locator('blockquote')).not.toContainText('5 business days')
  await citation.focus()
  await page.keyboard.press('Enter')
  const citedPage = page.locator('#iw-document-page-2')
  await expect(citedPage).toBeFocused()
  await expect(citedPage.getByText('Page 2', { exact: true })).toBeInViewport()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'assistant fits the phone screen')

  const ownerContext = await app.browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ownerContext.addCookies([app.ownerCookie()])
  const commentsPath = `/api/inkwell/envelopes/${id}/comments`
  const senderThreads = async () => {
    const response = await ownerContext.request.get(app.origin + commentsPath)
    assert.equal(response.status(), 200)
    return (await response.json()).threads
  }
  assert.deepEqual(await senderThreads(), [])
  assert.deepEqual(writes, [])
  assert.deepEqual(questionsOnNetwork, [])

  await page.getByRole('button', { name: 'Share question with sender' }).click()
  await expect(page.getByText('Question shared with the sender in Document comments.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Share question with sender' })).toHaveCount(0)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].page, 1, 'the comment uses the signer-visible page index')
  assert.deepEqual(writes[0].audience, ['sender', 'recipient:0'])
  assert.equal(writes[0].text, termination)
  assert.deepEqual(questionsOnNetwork, ['POST'])
  const threads = await senderThreads()
  assert.equal(threads.length, 1)
  assert.equal(threads[0].document, 1)
  assert.equal(threads[0].page, 2, 'the server maps the citation to the envelope page')
  assert.deepEqual(threads[0].messages.map(message => message.text), [termination])
  const envelope = await (await ownerContext.request.get(`${app.origin}/api/inkwell/envelopes/${id}`)).json()
  assert.equal(envelope.envelope.status, 'awaiting_signature')
  assert.ok(envelope.envelope.signers.every(signer => !signer.signedAt))

  const sender = await ownerContext.newPage()
  await sender.goto(`${app.origin}/app`)
  await sender.getByRole('row', { name: new RegExp(title) }).click()
  const senderComments = sender.getByRole('region', { name: 'Document comments', exact: true })
  await senderComments.locator('summary').click()
  await expect(senderComments.getByText(termination, { exact: true })).toBeVisible()
  await expect(senderComments.getByText(hidden, { exact: true })).toHaveCount(0)

  const manager = await app.browser.newPage({ viewport: { width: 1440, height: 900 } })
  await openSigning(manager, managerInvitation)
  await ask(manager, hidden)
  await expect(manager.locator('blockquote')).toContainText(privateAmount)
  await manager.locator('summary').filter({ hasText: /^Document comments$/ }).click()
  await expect(manager.getByText('No comments shared with you.', { exact: true })).toBeVisible()
  console.log('AGENT-008 passed: bilingual field help, recipient-scoped PDF citations, refusals, private questions and explicit comment sharing')
} catch (error) {
  await screenshots(app.browser, 'agent-008-failure')
  throw error
} finally {
  await app.close()
}
