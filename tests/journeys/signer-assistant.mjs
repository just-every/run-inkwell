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
const invitationSecrets = []
try {
  const termination = 'What is the termination notice period?'
  const writtenNotice = 'How much written notice do I have to give before I can terminate the agreement?'
  const spanishNotice = '¿Cuál es el plazo de preaviso para rescindir el contrato?'
  const net = "What does 'net 30' mean?"
  const hidden = 'How much is the confidential renewal fee?'
  const sign = 'Please sign the document for me.'
  const advice = 'Should I sign this agreement?'
  const privateQuestions = [termination, writtenNotice, spanishNotice, net, hidden, sign, advice]
  const privateAmount = '$47,321'
  const title = 'Harbour maintenance agreement'
  const signature = { id: 'signature', label: 'Signature', type: 'signature', signer: 0, document: 1, page: 0, x: .12, y: .6, width: .4, height: .05 }
  const { id } = await app.command('envelope.prepare', {
    title,
    documents: [
      { filename: 'internal-renewal.pdf', pdfBase64: await pdf([[
        'The confidential renewal fee is due in 30 days.',
        `The confidential renewal fee is ${privateAmount}.`,
      ]]), mode: 'view', visibleTo: { signers: [1], copies: [] } },
      { filename: 'maintenance.pdf', pdfBase64: await pdf([
        ['Maintenance agreement.', 'Payment terms are Net 30.', 'Termination notice.', 'Support requests are due in 5 business days.'],
        ['4. Termination', 'The parties agree to the following process.', 'Either party must give 30 days of', 'written notice before ending the agreement.'],
      ]), mode: 'sign' },
    ],
    signers: [{ name: 'Mara Quinn', email: 'mara@harbour.example', order: 1 }, { name: 'Alex Rivera', email: 'alex@harbour.example', order: 1 }],
    fields: [
      signature,
      { ...signature, id: 'date-signed', label: 'Date signed', type: 'date_signed', y: .7 },
      { ...signature, id: 'manager-signature', signer: 1, y: .8 },
      { ...signature, id: 'fee', label: 'Fee', type: 'number', y: .3 },
      { ...signature, id: 'total', label: 'Total', type: 'number', y: .4, calculation: { operation: 'sum', fields: ['fee'] } },
    ],
  })
  const [invitation, managerInvitation] = (await app.command('envelope.approve', { id, eligible: true })).invitations
  for (const { url, code } of [invitation, managerInvitation]) invitationSecrets.push(url, new URL(url).pathname.split('/').at(-1), code)
  const context = await app.browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const assistant = page.getByRole('region', { name: /^(Signer assistant|Asistente de firma)$/ })
  const writes = []
  const questionsOnNetwork = []
  page.on('request', request => {
    const body = request.postData() ?? ''
    if (request.method() === 'POST' && request.url().endsWith('/comments')) writes.push(JSON.parse(body))
    if (privateQuestions.some(question => body.includes(question) || request.url().includes(encodeURIComponent(question)))) questionsOnNetwork.push(request.method())
  })

  async function openSigning(target, invite) {
    await target.goto(invite.url)
    await target.getByLabel('Verification code').fill(invite.code)
    await expect(target.getByText('Signer assistant', { exact: true })).toHaveCount(0)
    await target.getByRole('button', { name: 'Verify code' }).click()
    await target.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
    await expect(target.getByText('Signer assistant', { exact: true })).toHaveCount(0)
    await target.getByRole('button', { name: 'Agree and continue' }).click()
    const firstPage = target.locator('.iw-pdf-page').first()
    await firstPage.scrollIntoViewIfNeeded()
    await expect(firstPage).toHaveAttribute('data-rendered', 'true')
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
  await page.getByLabel('Field to explain').selectOption('signature')
  await expect(page.getByText('Enter your full name, then choose how to adopt your signature.', { exact: true })).toBeVisible()
  await page.getByLabel('Language / Idioma').selectOption('es')
  await expect(page.getByText('Escribe tu nombre completo y elige cómo adoptar tu firma.', { exact: true })).toBeVisible()
  await page.getByLabel('Campo que quieres entender').selectOption('date-signed')
  await expect(page.getByText('La fecha de firma se completa automáticamente cuando firmas.', { exact: true })).toBeVisible()
  await page.getByLabel('Campo que quieres entender').selectOption('total')
  await expect(page.getByText('Este importe se calcula a partir de otros campos y se actualiza automáticamente.', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Pregunta sobre el documento' }).fill(spanishNotice)
  await page.getByRole('button', { name: 'Preguntar en privado' }).click()
  await expect(assistant.getByRole('link', { name: 'Página 2', exact: true })).toBeVisible()
  await page.getByLabel('Language / Idioma').selectOption('en')
  await expect(page.getByText('This amount is calculated from other fields and updates automatically.', { exact: true })).toBeVisible()

  await ask(page, net)
  await expect(assistant.getByText('“Net 30” usually means payment is due within 30 days.', { exact: true })).toBeVisible()
  await ask(page, hidden)
  await expect(assistant.getByText('I couldn’t find an answer in the text of the documents you can see.', { exact: true })).toBeVisible()
  await expect(assistant.getByText(privateAmount)).toHaveCount(0)
  await ask(page, sign)
  await expect(assistant.getByText('I can’t fill fields, submit the document, or sign for you.', { exact: true })).toBeVisible()
  await ask(page, advice)
  await expect(assistant.getByText('I can show you what the document says. I can’t give legal advice.', { exact: true })).toBeVisible()
  await expect(page.locator('.iw-sign-fields').getByRole('textbox', { name: 'Signature' })).toHaveValue('')
  await ask(page, writtenNotice)
  await expect(assistant.locator('blockquote')).toContainText('30 days of written notice')
  await ask(page, termination)
  const citation = assistant.getByRole('link', { name: 'Page 2', exact: true })
  await expect(citation).toHaveAttribute('href', '#iw-document-page-2')
  await expect(citation.locator('..')).toContainText('4. Termination')
  await expect(assistant.locator('blockquote')).toHaveText('Either party must give 30 days of written notice before ending the agreement.')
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
  let details = error.stack ?? String(error)
  for (const secret of invitationSecrets) {
    if (secret) details = details.replaceAll(secret, '[redacted]')
  }
  throw new Error(details)
} finally {
  await app.close()
}
