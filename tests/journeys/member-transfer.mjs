import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { startInkwellWithMail } from './mail-worker.mjs'
import { screenshots } from './worker.mjs'

const app = await startInkwellWithMail()
try {
  const command = async (cookie, name, input, status = 200) => (await app.call('/api/inkwell/commands', {
    body: { command: name, input, commandId: crypto.randomUUID() }, cookie, status,
  })).value.result
  async function invite(name, email, role) {
    await app.call('/auth/invite', { body: { email, displayName: name, role }, cookie: app.owner, status: 202 })
    const link = new URL(app.mail(email, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
    const { cookie } = await app.call('/auth/confirm', { body: { token: link.searchParams.get('token') }, status: 303 })
    const { value: { actor } } = await app.call('/api/inkwell', { cookie })
    return { ...actor, cookie }
  }
  const admin = await invite('Dana Admin', 'admin@harbour.example', 'admin')
  const departing = await invite('Alex Sender', 'alex@harbour.example', 'member')
  const successor = await invite('Sam Sender', 'sam@harbour.example', 'member')
  const viewer = await invite('Val Viewer', 'val@harbour.example', 'member')
  const colleague = await invite('Cory Sender', 'cory@harbour.example', 'member')
  for (const { id } of [departing, successor, colleague]) await app.command('member.role', { operatorId: id, role: 'sender' })

  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const folder = await command(departing.cookie, 'template.folder_create', { name: 'Harbour agreements' })
  const definition = {
    title: 'Harbour departure agreement',
    filename: 'agreement.pdf',
    folderId: folder.id,
    pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    roles: [{ role: 'Client', order: 1 }],
    fields: [{ id: 'signature', label: 'Client signature', type: 'signature', signer: 0, page: 0, x: .1, y: .3, width: .4, height: .06 }],
  }
  const template = await command(departing.cookie, 'template.save', definition)
  await command(departing.cookie, 'template.share', { id: template.id, email: colleague.email, access: 'use' })
  const listTemplates = async (cookie, filter = '') => (await app.call('/api/inkwell/templates' + filter, { cookie })).value.templates
  assert.equal((await listTemplates(successor.cookie)).length, 0)
  const detail = async (cookie, id, status = 200) => (await app.call('/api/inkwell/envelopes/' + id, { cookie, status })).value.envelope
  const cases = []
  for (const [name, email] of [['Mara Quinn', 'mara@clients.example'], ['Rory Shaw', 'rory@clients.example']]) {
    const { id } = await command(departing.cookie, 'template.use', { id: template.id, recipients: [{ name, email }] })
    await command(departing.cookie, 'envelope.approve', { id, eligible: true })
    const invitation = app.mail(email, 'Please sign:')
    const path = '/api' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
    cases.push({ id, name, email, path, invitationId: invitation.id })
    assert.equal((await detail(admin.cookie, id)).status, 'awaiting_signature')
    await detail(successor.cookie, id, 403)
  }
  const firstSession = await app.verify(cases[0].email)
  assert.ok(firstSession.path === cases[0].path, 'the first signer opened their original invitation before transfer')

  const transfer = { from: departing.id, to: successor.id }
  await command('', 'member.transfer_work', transfer, 401)
  await command(admin.cookie, 'member.transfer_work', transfer, 409)
  await app.call('/auth/operator/status', { body: { operatorId: departing.id, status: 'inactive' }, cookie: successor.cookie, status: 403 })

  const context = await app.browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  const [cookieName, cookieValue] = admin.cookie.split('=')
  await context.addCookies([{ name: cookieName, value: cookieValue, url: app.origin }])
  const page = await context.newPage()
  await page.goto(app.origin + '/app')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Deactivate ' + departing.email }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await detail(departing.cookie, cases[0].id)
  await page.getByRole('button', { name: 'Deactivate ' + departing.email }).click()
  await page.getByRole('button', { name: 'Confirm deactivation' }).click()
  await page.getByRole('heading', { name: 'Transfer a departing sender’s work' }).waitFor()

  await command(successor.cookie, 'member.transfer_work', transfer, 403)
  await command(viewer.cookie, 'member.transfer_work', transfer, 403)
  assert.equal((await app.call('/api/inkwell', { cookie: colleague.cookie })).value.departingSenders, undefined)
  await command(admin.cookie, 'member.transfer_work', { ...transfer, to: viewer.id }, 409)
  await command(admin.cookie, 'member.transfer_work', { ...transfer, to: departing.id }, 409)
  await command(admin.cookie, 'member.transfer_work', { ...transfer, to: crypto.randomUUID() }, 409)
  await detail(departing.cookie, cases[0].id, 401)

  await page.setViewportSize({ width: 390, height: 844 })
  const sender = page.getByLabel('Deactivated sender'), newOwner = page.getByLabel('New owner')
  assert.deepEqual(await sender.locator('option').allTextContents(), ['Choose a sender', 'Alex Sender (alex@harbour.example)'])
  assert.equal(await newOwner.locator(`option[value="${viewer.id}"]`).count(), 0)
  await sender.selectOption(departing.id)
  await newOwner.selectOption(successor.id)
  const lastBeforeTransfer = await app.db.prepare('SELECT max(sequence) FROM agent_door_events').first('max(sequence)')
  const sent = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/inkwell/commands')
  await page.getByRole('button', { name: 'Transfer work', exact: true }).click()
  await page.getByText('Transferred 2 envelopes and 1 template to Sam Sender.', { exact: true }).waitFor()
  await sender.waitFor({ state: 'detached' })
  const replay = (await app.call('/api/inkwell/commands', { body: (await sent).postDataJSON(), cookie: admin.cookie })).value.result
  assert.deepEqual(replay, { envelopes: 2, templates: 1 })
  await command(admin.cookie, 'member.transfer_work', transfer, 409)
  const { results: changedRows } = await app.db.prepare('SELECT event FROM agent_door_events WHERE sequence>? ORDER BY sequence').bind(lastBeforeTransfer).all()
  const changedAgreements = changedRows.map(row => JSON.parse(row.event))
  assert.deepEqual(changedAgreements.map(event => event.uri), cases.map(item => `inkwell://agreement/${item.id}`).sort())

  const before = { ownerId: departing.id }, after = { ownerId: successor.id }
  for (const [index, item] of cases.entries()) {
    const envelope = await detail(successor.cookie, item.id)
    assert.equal(envelope.createdBy, successor.id)
    assert.equal(envelope.access, 'edit')
    assert.equal(envelope.mayShare, true)
    assert.equal(envelope.status, 'awaiting_signature')
    const changes = envelope.events.filter(event => event.action === 'envelope.ownership_transferred')
    assert.equal(changes.length, 1)
    assert.equal(changes[0].actor, admin.id)
    assert.deepEqual(changes[0].detail, { before, after })
    const change = changedAgreements.find(event => event.uri === `inkwell://agreement/${item.id}`)
    assert.deepEqual(change, { id: change.id, uri: change.uri, type: 'agreement.updated',
      version: envelope.version, status: envelope.status, actor: { kind: 'person', person: { id: admin.id, name: admin.name } }, at: changes[0].at })
    assert.equal(envelope.events.find(event => event.action === 'envelope.prepared').actor, departing.id)
    assert.equal(app.mail(item.email, 'Please sign:').id, item.invitationId, 'the original invitation is still the latest one')
    const signing = index === 0 ? firstSession : await app.verify(item.email)
    assert.ok(signing.path === item.path, 'signing uses the link issued before transfer')
    await app.call(item.path + '/sign', {
      body: { values: { signature: item.name }, consent: true, commandId: crypto.randomUUID() },
      cookie: signing.cookie,
    })
    assert.equal((await detail(successor.cookie, item.id)).status, 'completed')
    const { value: integrity } = await app.call(`/api/inkwell/envelopes/${item.id}/verify`, { cookie: successor.cookie })
    assert.equal(integrity.ok, true, 'the executed record and transferred audit chain verify')
    assert.ok(app.mail(successor.email, 'Completed:'))
  }
  const feed = (await app.call('/api/inkwell/notices', { cookie: successor.cookie })).value.notices
  assert.deepEqual(feed.filter(notice => notice.event === 'completed').map(notice => notice.envelopeId).sort(), cases.map(item => item.id).sort())
  assert.equal(app.sent().filter(message => message.to.includes(successor.email) && message.subject.startsWith('Completed:')).length, 2)
  assert.equal(app.mail(departing.email, 'Completed:'), undefined)

  const owned = (await listTemplates(successor.cookie, '?folder=' + folder.id)).find(item => item.id === template.id)
  assert.equal(owned?.createdBy, successor.id)
  assert.equal(owned?.access, 'manage')
  assert.equal(owned?.version, template.version)
  assert.equal(owned?.folder.id, folder.id)
  assert.deepEqual(owned?.shares.map(share => [share.operatorId, share.access]), [[colleague.id, 'use']])
  assert.equal((await listTemplates(colleague.cookie))[0]?.access, 'use')
  const reused = await command(successor.cookie, 'template.use', { id: template.id, recipients: [{ name: 'Jules Doe', email: 'jules@clients.example' }] })
  const draft = await detail(successor.cookie, reused.id)
  assert.equal(draft.status, 'prepared')
  assert.equal(draft.template.id, template.id)
  assert.equal(draft.fields[0].id, 'signature')
  await command(successor.cookie, 'envelope.approve', { id: reused.id, eligible: true })
  assert.ok(app.mail('jules@clients.example', 'Please sign:'))

  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(new Date())
  const reportsPath = '/api/inkwell/reports/envelopes?' + new URLSearchParams({ from: today, to: today })
  for (const cookie of [admin.cookie, successor.cookie]) {
    const { value: { senders } } = await app.call(reportsPath, { cookie })
    assert.deepEqual(senders.map(({ id, sent, completed }) => ({ id, sent, completed })), [
      { id: departing.id, sent: 2, completed: 2 },
      { id: successor.id, sent: 1, completed: 0 },
    ])
  }
  assert.deepEqual((await app.call(reportsPath, { cookie: colleague.cookie })).value.senders, [])

  for (const [action, target, expectedAfter] of [
    ['template.ownership_transferred', 'template:' + template.id, after],
    ['member.work_transferred', 'member:' + departing.id, { ...after, envelopes: 2, templates: 1 }],
  ]) {
    const { value: { entries } } = await app.call('/api/inkwell/audit?' + new URLSearchParams({ action, target }), { cookie: admin.cookie })
    assert.equal(entries.length, 1)
    assert.equal(entries[0].actorId, admin.id)
    assert.deepEqual(entries[0].before, before)
    assert.deepEqual(entries[0].after, expectedAfter)
  }
  const { value: templateEdits } = await app.call('/api/inkwell/audit?' + new URLSearchParams({
    action: 'template.updated', target: 'template:' + template.id,
  }), { cookie: admin.cookie })
  assert.deepEqual(templateEdits.entries, [], 'an ownership change does not report a template definition edit')

  const { value: archive } = await app.call('/api/inkwell/archive', { cookie: app.owner })
  const restored = await startInkwellWithMail()
  try {
    await restored.call('/api/inkwell/archive/restore', { body: { archive }, cookie: restored.owner })
    for (const { id } of cases) {
      const path = '/api/inkwell/envelopes/' + id
      const { value: { envelope } } = await restored.call(path, { cookie: restored.owner })
      assert.equal(envelope.createdBy, successor.id)
      assert.deepEqual(envelope.events, (await detail(successor.cookie, id)).events)
      assert.equal((await restored.call(path + '/verify', { cookie: restored.owner })).value.ok, true)
    }
    const { value: { templates } } = await restored.call('/api/inkwell/templates', { cookie: restored.owner })
    const restoredTemplate = templates.find(item => item.id === template.id)
    assert.equal(restoredTemplate?.createdBy, successor.id)
    assert.equal(restoredTemplate?.version, owned.version)
    assert.deepEqual(restoredTemplate?.fields, owned.fields)
  } finally {
    await restored.close()
  }
  console.log('ADMIN-002 People deactivation and transfer preserved two original invitations, completion notices, sender reports and reusable template custody')
} catch (error) {
  await screenshots(app.browser, 'member-transfer')
  throw error
} finally {
  await app.close()
}
