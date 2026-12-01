// PREP-006: use the built app to opt in, review and edit a suggestion, and save only the accepted draft changes.
import assert from 'node:assert/strict'
import { screenshots, startInkwell } from './worker.mjs'
import { parties, unmarkedAgreement } from '../fixtures/unmarked-agreement.mjs'

const { origin, ownerCookie, browser, close } = await startInkwell()
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await context.addCookies([ownerCookie()])
  const page = await context.newPage()
  let runs = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/documents/suggestions')) runs++
  })
  await page.goto(origin + '/app')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('region', { name: 'Local document suggestions', exact: true })
  await settings.getByRole('status').filter({ hasText: 'Local suggestions disabled.' }).waitFor()
  await settings.getByRole('button', { name: 'Enable local suggestions' }).click()
  await settings.getByRole('status').filter({ hasText: 'Local suggestions enabled.' }).waitFor()
  const contact = await page.request.post(origin + '/api/inkwell/contacts', { headers: { origin }, data: { name: parties[0].name, email: parties[0].email } })
  assert.ok(contact.ok())
  await page.getByRole('button', { name: 'Envelopes', exact: true }).click()
  await page.getByRole('button', { name: 'New envelope' }).click()
  await page.getByLabel('Envelope title').fill('Harbour Studio agreement review')
  await page.getByLabel('Fixed PDF document').setInputFiles({ name: 'agreement.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await unmarkedAgreement()) })
  const review = page.getByRole('group', { name: 'Document suggestions', exact: true })
  await review.getByRole('button', { name: 'Suggest fields and recipients' }).waitFor()
  assert.equal(runs, 0, 'upload does not run detection')
  await review.getByRole('button', { name: 'Suggest fields and recipients' }).click()
  await review.getByRole('status').filter({ hasText: '6 field and 2 recipient suggestions' }).waitFor()
  assert.equal(runs, 1)
  assert.equal(await page.getByLabel('Recipient 1 name', { exact: true }).inputValue(), '')
  assert.equal(await page.getByLabel('Recipient 2 name', { exact: true }).inputValue(), '')
  assert.equal(await page.locator('.iw-placed [data-field-id]').count(), 0)
  const client = review.getByRole('group', { name: /^Client recipient/ })
  const provider = review.getByRole('group', { name: /^Service provider recipient/ })
  assert.equal(await client.getByLabel('Suggested email').inputValue(), parties[0].email)
  await provider.getByRole('button', { name: 'Reject recipient' }).click()
  assert.equal(await page.getByLabel('Recipient 1 name', { exact: true }).inputValue(), '')
  await page.getByLabel('Recipient 1 name', { exact: true }).fill('Theo P.')
  await page.getByLabel('Recipient 1 email', { exact: true }).fill('theo.reviewed@harbour.example')
  await client.getByLabel('Suggested name').fill('Mara Q.')
  await client.getByLabel('Use for').selectOption('1')
  await client.getByRole('button', { name: 'Use recipient', exact: true }).click()
  assert.equal(await page.getByLabel('Recipient 2 name', { exact: true }).inputValue(), 'Mara Q.')
  const providerSignature = review.getByRole('group', { name: 'Signature suggestion' }).last()
  assert.equal(await providerSignature.getByLabel('Assign to').inputValue(), '', 'a different draft identity requires explicit assignment')
  assert.ok(await providerSignature.getByRole('button', { name: 'Accept field' }).isDisabled())
  await page.getByLabel('Recipient 1 email', { exact: true }).fill(parties[1].email)
  assert.equal(await providerSignature.getByLabel('Assign to').inputValue(), '0', 'match the same email even in the opposite routing place')

  await review.getByRole('group', { name: 'Date signed suggestion' }).last().getByRole('button', { name: 'Reject field' }).click()
  const edited = review.getByRole('group', { name: 'Full name suggestion' }).first()
  await edited.getByLabel('Field label').fill('Name reviewed by sender')
  await edited.getByText('Position on page (points)', { exact: true }).click()
  await edited.getByLabel('Left', { exact: true }).fill('184')
  await edited.getByRole('button', { name: 'Accept field' }).click()
  const pending = review.getByRole('button', { name: 'Accept field' })
  for (let count = 0; count < 4; count++) await pending.first().click()
  await review.getByRole('status').filter({ hasText: 'No suggestions to review.' }).waitFor()
  assert.equal(await page.locator('.iw-placed [data-field-id]').count(), 5)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the review fits a phone')
  await page.getByRole('button', { name: 'Save prepared envelope' }).click()
  await page.getByRole('checkbox', { name: /I reviewed this envelope/ }).waitFor()
  const list = await (await page.request.get(origin + '/api/inkwell/envelopes?q=Harbour%20Studio%20agreement%20review')).json()
  const { envelope } = await (await page.request.get(origin + '/api/inkwell/envelopes/' + list.envelopes[0].id)).json()
  assert.equal(envelope.status, 'prepared')
  assert.equal(envelope.fields.length, 5)
  assert.ok(envelope.fields.every(field => field.origin === 'detection' && field.detection.documentSha256 === envelope.documents[0].sha256))
  assert.equal(envelope.fields.some(field => field.type === 'date_signed' && field.page === 1), false)
  assert.ok(envelope.fields.every(field => field.signer === 1 - field.page), 'fields follow the reviewed people instead of the PDF party order')
  assert.equal(envelope.fields.find(field => field.label === 'Name reviewed by sender').x * 612, 184)
  assert.deepEqual(envelope.signers.map(({ name, email }) => ({ name, email })), [
    { name: 'Theo P.', email: parties[1].email }, { name: 'Mara Q.', email: parties[0].email },
  ])
  await context.close()
  console.log('PREP-006: enabled local detection, edited and reviewed proposals on mobile, and saved only the accepted suggestions')
} catch (error) {
  await screenshots(browser, 'prep-006-failure')
  throw error
} finally {
  await close()
}
