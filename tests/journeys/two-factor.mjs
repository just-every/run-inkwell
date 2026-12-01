import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { startInkwellWithMail } from './mail-worker.mjs'

const factor = '/auth/two-factor'
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function authenticatorCode(secret, offset = 0) {
  const bits = [...secret].map(letter => base32.indexOf(letter).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset))
  const mac = createHmac('sha1', key).update(counter).digest()
  return String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

async function certificateText(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loading = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname })
  try {
    const pdf = await loading.promise
    const text = []
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent()
      text.push(...content.items.map(item => item.str))
    }
    return text.join(' ').replace(/\s+/g, ' ')
  } finally { await loading.destroy() }
}

export async function twoFactorJourney() {
  // Chromium's RP ID is a domain, so use a named loopback origin.
  const app = await startInkwellWithMail({ localhost: true, firstInvitationSent: false,
    networkEdge: request => {
      if (new URL(request.url).hostname === 'cloudflare-dns.com') return Response.json({ Status: 3 })
    },
  })
  try {
    const ownerContext = await app.browser.newContext()
    await ownerContext.addCookies([app.ownerCookie()])
    const owner = await ownerContext.newPage()
    const operatorCookie = async context => {
      const cookie = (await context.cookies(app.origin)).find(value => value.name === app.ownerCookie().name)
      return cookie ? cookie.name + '=' + cookie.value : ''
    }
    const json = async (page, path, body, expected = 200) => {
      const response = body === undefined ? await page.request.get(app.origin + path)
        : await page.request.post(app.origin + path, { data: body, headers: { origin: app.origin } })
      assert.equal(response.status(), expected, path)
      return response.json()
    }
    async function confirmMail(page, email, subject) {
      const message = app.mail(email, subject)
      assert.ok(message, 'Authentication email reached the local mail edge')
      await page.goto(message.text.match(/http:\/\/localhost:\d+\/auth\/confirm\?[^\s]+/)[0])
      await page.getByRole('button', { name: 'Confirm', exact: true }).click()
    }
    async function invite(page, email, name) {
      await json(owner, '/auth/invite', { email, displayName: name, role: 'member', returnTo: '/app' }, 202)
      await confirmMail(page, email, "You're invited to")
    }
    async function signIn(page, email) {
      await json(page, '/auth/magic-link', { email, returnTo: '/app' }, 202)
      await confirmMail(page, email, 'Your sign-in link for')
    }
    async function signOut(page) {
      const response = await page.request.post(app.origin + '/auth/signout', { data: {}, headers: { origin: app.origin } })
      assert.equal(response.status(), 204)
    }
    async function enrollTotp(page) {
      await page.getByRole('button', { name: 'Set up an authenticator app' }).click()
      await expect(page.locator('#authenticator-qr')).toBeVisible()
      await expect.poll(() => page.locator('#authenticator-qr').evaluate(image => image.naturalWidth)).toBe(192)
      const secret = await page.locator('#authenticator-key').textContent()
      // The previous step is valid. Its consumption leaves the current code
      // available for a fresh sign-in without waiting for a clock boundary.
      await page.getByLabel('Authenticator code', { exact: true }).fill(authenticatorCode(secret, -1))
      await page.getByRole('button', { name: 'Verify and finish setup' }).click()
      return secret
    }
    async function saveRecoveryCodes(page) {
      await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeFocused()
      const codes = await page.locator('#factor-recovery-codes code').allTextContents()
      assert.equal(new Set(codes).size, 8)
      await page.getByRole('link', { name: 'Continue to Inkwell' }).click()
      await expect(page).toHaveURL(/\/app$/)
      return codes
    }

    const totpContext = await app.browser.newContext({ viewport: { width: 390, height: 844 } })
    const totpPage = await totpContext.newPage()
    const totpEmail = 'authenticator@harbour.example'
    await invite(totpPage, totpEmail, 'Authenticator Member')
    await expect(totpPage).toHaveURL(/\/app$/)
    const oldMember = await operatorCookie(totpContext)
    await owner.goto(app.origin + '/app')
    await owner.getByRole('button', { name: 'Settings', exact: true }).click()
    await owner.getByRole('link', { name: 'Two-factor sign-in', exact: true }).click()
    const policy = owner.getByRole('checkbox', { name: /Require two-factor sign-in/ })
    await expect(policy).not.toBeChecked()
    await enrollTotp(owner)
    await saveRecoveryCodes(owner)
    await app.call('/auth/session', { cookie: app.owner, status: 401 })
    await owner.goto(app.origin + factor)
    await policy.check()
    await owner.getByRole('button', { name: 'Save policy' }).click()
    await expect(owner.getByRole('status')).toHaveText('Two-factor sign-in policy saved.')
    const policyAudit = await json(owner, '/api/inkwell/audit?action=two_factor.policy_changed')
    assert.equal(policyAudit.entries.length, 1)
    assert.deepEqual(policyAudit.entries[0].before, { required: false })
    assert.deepEqual(policyAudit.entries[0].after, { required: true })
    assert.equal(policyAudit.entries[0].actorId, (await json(owner, '/auth/session')).operatorId)

    // Mail readiness makes its own write fence using the verified owner session.
    await owner.goto(app.origin + '/setup/mail')
    await owner.getByLabel('SPF records').fill('TXT send.harbour.example v=spf1 include:mail-provider.example -all')
    await owner.getByLabel('DKIM records').fill('TXT provider._domainkey.harbour.example p=c3ludGhldGljLXB1YmxpYy1rZXk=')
    await owner.getByLabel('DMARC records').fill('TXT _dmarc.harbour.example v=DMARC1; p=quarantine')
    await owner.getByRole('button', { name: 'Save records and check DNS' }).click()
    await expect(owner.locator('code').filter({ hasText: 'TXT send.harbour.example v=spf1 include:mail-provider.example -all' })).toBeVisible()
    await owner.getByLabel('Reason', { exact: true }).fill('The provider has already verified the sending domain.')
    await owner.getByRole('checkbox', { name: /Allow production invitations/ }).check()
    await owner.getByRole('button', { name: 'Record override' }).click()
    await expect(owner.getByText(/An owner override allows the first production invitation/)).toBeVisible()

    await app.call('/api/inkwell', { cookie: oldMember, status: 401 })
    await app.call(factor + '/policy', { body: { required: false }, cookie: oldMember, status: 403 })
    await totpPage.goto(app.origin + '/app?factor=required')
    await expect(totpPage.getByRole('heading', { name: 'Set up two-factor sign-in' })).toBeVisible()
    await expect(totpPage).toHaveURL(/returnTo=%2Fapp%3Ffactor%3Drequired/)
    await app.call('/api/inkwell/commands', { body: {}, cookie: oldMember, status: 401 })
    await app.call('/auth/display-name', { body: { displayName: 'Pending member' }, cookie: oldMember, status: 401 })
    // Use the default continuation for the remainder of the browser journey.
    await totpPage.goto(app.origin + '/app')
    const totpSecret = await enrollTotp(totpPage)
    const recovery = await saveRecoveryCodes(totpPage)
    assert.equal((await json(totpPage, '/auth/session')).secondFactor, 'totp')
    await json(totpPage, factor + '/policy', { required: false }, 403)

    await signOut(totpPage)
    await signIn(totpPage, totpEmail)
    await expect(totpPage.getByRole('heading', { name: 'Verify your sign-in' })).toBeVisible()
    const limited = await operatorCookie(totpContext)
    const getAcceptedWindow = () => [-1, 0, 1].map(offset => authenticatorCode(totpSecret, offset))
    let invalid = 0
    while (getAcceptedWindow().includes(String(invalid).padStart(6, '0'))) invalid++
    await totpPage.getByLabel('Authenticator code', { exact: true }).fill(String(invalid).padStart(6, '0'))
    await totpPage.getByRole('button', { name: 'Verify authenticator code' }).click()
    await expect(totpPage.getByRole('alert')).toHaveText(/proof is invalid/)
    await app.call('/auth/session', { cookie: limited, status: 401 })
    await totpPage.getByLabel('Authenticator code', { exact: true }).fill(authenticatorCode(totpSecret))
    await totpPage.getByRole('button', { name: 'Verify authenticator code' }).click()
    await expect(totpPage).toHaveURL(/\/app$/)
    assert.equal((await json(totpPage, '/auth/session')).secondFactor, 'totp')
    await app.call('/api/inkwell', { cookie: limited, status: 401 })

    await signOut(totpPage)
    await signIn(totpPage, totpEmail)
    await totpPage.getByLabel('Recovery code', { exact: true }).fill(recovery[0])
    await totpPage.getByRole('button', { name: 'Verify recovery code', exact: true }).click()
    await expect(totpPage).toHaveURL(/\/app$/)
    assert.equal((await json(totpPage, '/auth/session')).secondFactor, 'recovery')
    await signOut(totpPage)
    await signIn(totpPage, totpEmail)
    await totpPage.getByLabel('Recovery code', { exact: true }).fill(recovery[0])
    await totpPage.getByRole('button', { name: 'Verify recovery code', exact: true }).click()
    await expect(totpPage.getByRole('alert')).toHaveText(/already been used/)
    assert.equal((await totpPage.request.get(app.origin + '/api/inkwell')).status(), 401)

    const passkeyEmail = 'passkey@harbour.example'
    const passkeyContext = await app.browser.newContext()
    const passkey = await passkeyContext.newPage()
    const devtools = await passkeyContext.newCDPSession(passkey)
    await devtools.send('WebAuthn.enable')
    const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    })
    await invite(passkey, passkeyEmail, 'Passkey Member')
    await expect(passkey.getByRole('heading', { name: 'Set up two-factor sign-in' })).toBeVisible()
    await passkey.getByRole('button', { name: 'Create a passkey' }).click()
    await saveRecoveryCodes(passkey)
    assert.equal((await devtools.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length, 1)
    await signOut(passkey)
    await signIn(passkey, passkeyEmail)
    assert.equal((await json(passkey, factor + '/recovery', { code: recovery[1] }, 403)).error, 'invalid_factor')
    await passkey.getByRole('button', { name: 'Verify with your passkey' }).click()
    await expect(passkey).toHaveURL(/\/app$/)
    const session = await json(passkey, '/auth/session')
    assert.equal(session.secondFactor, 'passkey')

    const audit = await json(owner, '/api/inkwell/audit?action=two_factor.verified')
    const proofs = audit.entries.filter(entry => entry.actorId === session.operatorId).map(entry => entry.after)
    assert.deepEqual(proofs, [
      { signIn: 'emailed sign-in link', secondFactor: 'passkey' },
      { signIn: 'emailed invitation link', secondFactor: 'passkey' },
    ])
    assert.equal(audit.entries.filter(entry => entry.after.secondFactor === 'recovery').length, 1)

    const command = async (page, name, input) => (await json(page, '/api/inkwell/commands', { command: name, input, commandId: crypto.randomUUID() })).result
    await command(owner, 'member.role', { operatorId: session.operatorId, role: 'sender' })
    const pdf = await PDFDocument.create()
    pdf.addPage([612, 792]).drawText('Harbour agreement', { x: 50, y: 740, size: 16 })
    const title = 'Harbour passkey signing'
    const { id } = await command(passkey, 'envelope.prepare', {
      title, filename: 'harbour.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
      signers: [{ name: 'Passkey Member', email: passkeyEmail }],
      fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .07 }],
    })
    assert.equal((await command(passkey, 'envelope.approve', { id, eligible: true })).signInApp, true)
    await passkey.reload()
    await passkey.getByRole('row', { name: new RegExp(title) }).click()
    await passkey.getByRole('button', { name: 'Review and sign', exact: true }).click()
    await passkey.getByRole('checkbox', { name: /I have read the/ }).check()
    await passkey.getByRole('button', { name: 'Agree and continue', exact: true }).click()
    await passkey.getByRole('textbox', { name: /Signature/ }).fill('Passkey Member')
    await passkey.getByRole('checkbox', { name: /consent to electronic signatures/ }).check()
    await passkey.getByRole('button', { name: 'Sign document', exact: true }).click()
    await expect(passkey.getByRole('heading', { name: 'All signatures are complete.' })).toBeVisible()
    const certificate = await passkey.request.get(app.origin + '/api/inkwell/envelopes/' + id + '/artifacts/certificate')
    assert.equal(certificate.status(), 200)
    const certificateBytes = await certificate.body()
    assert.match(await certificateText(certificateBytes), /signed in by emailed sign-in link \+ passkey/)

    const { value: archive } = await app.call('/api/inkwell/archive', { cookie: await operatorCookie(ownerContext) })
    const manifest = JSON.parse(archive.ndjson.split('\n', 1)[0])
    assert.ok(manifest.tables.every(table => !table.name.startsWith('oa_') && table.name !== 'iw_account_audit'))
    assert.ok(!archive.ndjson.includes(recovery[1]), 'Recovery credentials stay in the source installation')
    const restored = await startInkwellWithMail({ bindings: { OWNER_EMAIL: 'owner@destination.example' } })
    try {
      await restored.call('/api/inkwell/archive/restore', { body: { archive }, cookie: restored.owner })
      const response = await fetch(restored.origin + '/api/inkwell/envelopes/' + id + '/artifacts/certificate', { headers: { cookie: restored.owner } })
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), certificateBytes)
      const destination = await restored.call('/auth/session', { cookie: restored.owner })
      assert.equal(destination.value.operator.email, 'owner@destination.example')
      assert.equal(destination.value.secondFactor, undefined)
    } finally { await restored.close() }
    console.log('ADMIN-009: browser enrollment and admission, passkey, authenticator and one-time recovery, account audit and signing certificate including archive restore passed.')
  } finally { await app.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await twoFactorJourney()
