import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { axe } from './a11y.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'
import { screenshots } from './worker.mjs'

const app = await startInkwellWithMail()
try {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const pdfBase64 = Buffer.from(await pdf.save()).toString('base64')
  const fields = [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .06 }]
  const email = 'onboarding@harbour.example'
  await app.call('/auth/invite', { body: { email, displayName: 'Jamal Price', role: 'member' }, cookie: app.owner, status: 202 })
  const token = new URL(app.mail(email, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
  const assignee = (await app.call('/auth/confirm', { body: { token }, status: 303 })).cookie
  const operatorId = (await app.call('/api/inkwell', { cookie: assignee })).value.actor.id
  const keyboard = async button => { await button.focus(); await button.press('Enter') }

  for (const width of [1440, 390]) {
    const title = `Onboarding agreement ${width}`
    const taskTitle = `Schedule the kickoff ${width}`
    const { id: templateId } = await app.command('template.save', { title, filename: 'agreement.pdf', pdfBase64, roles: [{ role: 'Client', order: 1 }], fields })
    const context = await app.browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390 })
    await context.addCookies([app.ownerCookie()])
    const page = await context.newPage()
    await page.goto(app.origin + '/app')
    await page.getByRole('button', { name: 'Templates', exact: true }).click()
    await keyboard(page.getByRole('button', { name: `Onboarding rule for ${title}` }))
    const editor = page.getByRole('region', { name: 'Onboarding task rule' })
    await editor.getByLabel('Task title').fill(taskTitle)
    await editor.getByLabel('Assign to').selectOption(operatorId)
    await editor.getByLabel('Due in calendar days after signing').fill('5')
    await keyboard(editor.getByRole('button', { name: 'Enable onboarding rule' }))
    await editor.getByText('Onboarding rule enabled.').waitFor()
    await axe(page, `AGENT-005 rule at ${width}`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    async function send(scenario) {
      const email = `onboarding-${scenario}-${width}@client.example`
      const { id } = await app.command('template.use', { id: templateId, recipients: [{ name: 'Mara Quinn', email }] })
      await app.command('envelope.approve', { id, eligible: true })
      return app.verify(email)
    }
    async function sign({ path, cookie }) {
      const { value } = await app.call(path + '/sign', { body: { commandId: crypto.randomUUID(), consent: true, values: { sig: 'Mara Quinn' } }, cookie })
      assert.equal(value.result.status, 'completed')
    }

    await sign(await send('assigned'))
    const pending = await send('revoked')
    await keyboard(editor.getByRole('button', { name: 'Revoke onboarding rule' }))
    await editor.getByText('Onboarding rule revoked.').waitFor()
    await sign(pending)

    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    const activity = page.getByRole('region', { name: 'Onboarding tasks' })
    const assigned = activity.getByRole('listitem').filter({ hasText: taskTitle })
    await assigned.getByText(/Assigned to Jamal Price · Due/).waitFor()
    await assigned.getByText(/^Receipt /).waitFor()
    const skipped = activity.getByRole('listitem').filter({ hasText: title }).filter({ hasText: 'Onboarding task not assigned' })
    await skipped.getByText('The onboarding rule was revoked or replaced before completion.').waitFor()
    await skipped.getByText(/^Receipt /).waitFor()
    assert.equal(await assigned.count(), 1)
    assert.equal(await skipped.count(), 1)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await axe(page, `AGENT-005 Activity at ${width}`)
    await context.close()
  }
  console.log('AGENT-005 keyboard rule controls, task, receipt and refusal in Activity at 1440/390')
} catch (error) { await screenshots(app.browser, 'onboarding-tasks'); throw error } finally { await app.close() }
