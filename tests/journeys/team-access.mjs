import assert from 'node:assert/strict'
import { startInkwellWithMail } from './mail-worker.mjs'

const inkwell = await startInkwellWithMail()
try {
  const email = 'dispatch@carrier.example'
  const ownerContext = await inkwell.browser.newContext()
  await ownerContext.addCookies([inkwell.ownerCookie()])
  const ownerPage = await ownerContext.newPage()
  await ownerPage.goto(inkwell.origin + '/app')
  await ownerPage.getByRole('button', { name: 'New envelope' }).waitFor()
  await ownerPage.getByRole('button', { name: 'Settings', exact: true }).click()
  await ownerPage.getByLabel('Member name').fill('Dispatch Coordinator')
  await ownerPage.getByLabel('Member email').fill(email)
  const submitted = ownerPage.waitForResponse(r => r.url().endsWith('/auth/invite') && r.request().method() === 'POST')
  await ownerPage.getByRole('button', { name: 'Send member invitation' }).click()
  const invitationResponse = await submitted
  assert.equal(invitationResponse.status(), 202, 'the native invitation endpoint accepts the form')
  await ownerPage.getByText('Invitation requested for ' + email + '.', { exact: true }).waitFor()
  assert.equal(await ownerPage.getByLabel('Role for ' + email).count(), 0, 'pending invitations are outside the active role list')

  const memberContext = await inkwell.browser.newContext()
  const memberPage = await memberContext.newPage()
  const invitation = inkwell.mail(email, '')
  const link = invitation?.text.match(/http:\/\/[^\s]+\/auth\/confirm\?[^\s]+/)?.[0]
  assert.ok(link, 'the native invitation mail has a confirmation link')
  const confirmation = new URL(link)
  const response = await memberContext.request.post(confirmation.origin + confirmation.pathname, {
    headers: { origin: inkwell.origin },
    data: { token: confirmation.searchParams.get('token') },
    maxRedirects: 0,
  })
  assert.equal(response.status(), 303)
  await memberPage.goto(inkwell.origin + '/app')
  await memberPage.getByText('Viewer', { exact: true }).waitFor()
  assert.equal(await memberPage.getByRole('button', { name: 'New envelope' }).count(), 0)
  assert.equal(await memberPage.getByRole('button', { name: 'Archive', exact: true }).count(), 0)
  await memberPage.getByRole('button', { name: 'Settings', exact: true }).click()
  await memberPage.getByRole('heading', { name: 'Your account' }).waitFor()
  assert.equal(await memberPage.getByRole('button', { name: 'Send member invitation' }).count(), 0)

  await ownerPage.reload()
  await ownerPage.getByRole('button', { name: 'New envelope' }).waitFor()
  await ownerPage.getByRole('button', { name: 'Settings', exact: true }).click()
  const roleChange = ownerPage.waitForResponse(r => r.url().endsWith('/api/inkwell/commands') && r.request().method() === 'POST')
  await ownerPage.getByLabel('Role for ' + email).selectOption('sender')
  assert.equal((await roleChange).status(), 200)
  await memberPage.reload()
  await memberPage.getByText('Sender', { exact: true }).waitFor()
  await memberPage.getByRole('button', { name: 'New envelope' }).waitFor()
  console.log('Member invitation and live role change passed')
} finally {
  await inkwell.close()
}
