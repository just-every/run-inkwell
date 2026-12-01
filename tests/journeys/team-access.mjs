import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'

const inkwell = await startInkwellWithMail()

async function acceptInvitation(page, email) {
  const link = inkwell.mail(email, '')?.text.match(/http:\/\/[^\s]+\/auth\/confirm\?[^\s]+/)?.[0]
  assert.ok(link, 'the native invitation email includes a confirmation link')
  const response = await page.goto(link).catch(() => { throw new Error('Could not open the invitation confirmation page') })
  assert.equal(response.status(), 200)
  await page.getByRole('heading', { name: /^Accept your invitation to / }).waitFor()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await page.waitForURL(inkwell.origin + '/app')
}

const openSettings = page => page.getByRole('button', { name: 'Settings', exact: true }).click()
const inviteButton = page => page.getByRole('button', { name: 'Send member invitation' })

try {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const definition = {
    filename: 'rate-confirmation.pdf',
    pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    signers: [{ name: 'Carrier Rep', email: 'carrier@northwind-freight.example', order: 1 }],
    fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }],
  }
  const sharedTitle = 'Northwind shared load'
  const privateTitle = 'Northwind private load'
  const shared = await inkwell.command('envelope.prepare', {
    ...definition, title: sharedTitle, customFields: [{ name: 'Load number', value: 'OH-260417', required: true }],
  })
  const unshared = await inkwell.command('envelope.prepare', { ...definition, title: privateTitle })
  const adminEmail = 'admin@northwind-freight.example'
  await inkwell.call('/auth/invite', { cookie: inkwell.owner, body: { email: adminEmail, displayName: 'Dispatch Admin', role: 'admin', returnTo: '/app' }, status: 202 })

  for (const width of [1440, 390]) {
    const viewport = { width, height: 900 }
    const senderContext = await inkwell.browser.newContext({ viewport })
    const inviterContext = await inkwell.browser.newContext({ viewport })
    const inviter = await inviterContext.newPage()
    const member = await senderContext.newPage()
    const email = `dispatch-${width}@northwind-freight.example`

    if (width === 1440) {
      await inviterContext.addCookies([inkwell.ownerCookie()])
      await inviter.goto(inkwell.origin + '/app')
    } else {
      await acceptInvitation(inviter, adminEmail)
    }

    await openSettings(inviter)
    const name = inviter.getByLabel('Member name')
    const address = inviter.getByLabel('Member email')
    await name.fill('Casey Reed')
    await address.fill(email)
    await axe(inviter, `People settings at ${width}px`)
    assert.ok(await inviter.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    const inviteResponse = inviter.waitForResponse(r => r.url().endsWith('/auth/invite') && r.request().method() === 'POST')
    await inviteButton(inviter).focus()
    await inviter.keyboard.press('Enter')
    assert.equal((await inviteResponse).status(), 202, 'the native invitation endpoint accepts the form')
    await expect(inviter.getByText(`Invitation requested for ${email}.`, { exact: true })).toBeVisible()
    const role = inviter.getByLabel('Role for ' + email)
    await expect(role).toHaveCount(0)

    await acceptInvitation(member, email)
    await expect(member.getByText('Viewer', { exact: true })).toBeAttached()
    await expect(member.getByRole('row', { name: new RegExp(privateTitle) })).toBeVisible()
    await expect(member.getByRole('button', { name: 'New envelope' })).toHaveCount(0)
    await expect(member.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0)
    await openSettings(member)
    await expect(member.getByRole('heading', { name: 'Your account' })).toBeVisible()
    await expect(inviteButton(member)).toHaveCount(0)

    await inviter.reload()
    await openSettings(inviter)
    await expect(role).toHaveValue('viewer')
    await name.fill('Casey Reed')
    await address.fill(email)
    await inviteButton(inviter).click()
    await expect(inviter.getByRole('alert').filter({ hasText: 'This email already belongs to a workspace account.' })).toBeVisible()
    await expect(address).toHaveValue(email)
    const roleChange = inviter.waitForResponse(r => r.url().endsWith('/api/inkwell/commands') && r.request().method() === 'POST')
    await role.selectOption('sender')
    assert.equal((await roleChange).status(), 200)
    await expect(role).toHaveValue('sender')

    await inviter.getByRole('button', { name: 'Envelopes', exact: true }).click()
    await inviter.getByRole('row', { name: new RegExp(sharedTitle) }).click()
    const detail = inviter.getByRole('region', { name: sharedTitle, exact: true })
    await detail.getByLabel('Member email').fill(email)
    await detail.getByRole('button', { name: 'Share', exact: true }).click()
    await expect(detail.getByText(email, { exact: true })).toBeVisible()

    await member.reload()
    await expect(member.getByText('Sender', { exact: true })).toBeAttached()
    await expect(member.getByRole('button', { name: 'New envelope' })).toBeVisible()
    await expect(member.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0)
    await member.getByRole('row', { name: new RegExp(sharedTitle) }).click()
    const sharedDetail = member.getByRole('region', { name: sharedTitle, exact: true })
    await expect(sharedDetail.getByText('OH-260417', { exact: true })).toBeVisible()
    await expect(sharedDetail.getByRole('button', { name: /^Approve/ })).toHaveCount(0)
    await expect(sharedDetail.getByRole('button', { name: /^Void envelope/ })).toHaveCount(0)
    await expect(member.getByRole('row', { name: new RegExp(privateTitle) })).toHaveCount(0)
    assert.equal((await senderContext.request.get(inkwell.origin + '/api/inkwell/envelopes/' + unshared.id)).status(), 403)
    assert.equal((await senderContext.request.get(inkwell.origin + '/api/inkwell/archive')).status(), 403)
    assert.equal((await senderContext.request.post(inkwell.origin + '/api/inkwell/commands', {
      headers: { origin: inkwell.origin },
      data: { command: 'envelope.approve', input: { id: shared.id, eligible: true }, commandId: crypto.randomUUID() },
    })).status(), 403, 'a view share cannot authorize sending')

    await senderContext.close()
    await inviterContext.close()
  }

  console.log('Owner and admin invitations, browser acceptance and view-only Sender access passed at 1440/390')
} finally {
  await inkwell.close()
}
