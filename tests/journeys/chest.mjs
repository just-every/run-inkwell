import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { startInkwellWithMail } from './mail-worker.mjs'

const live = process.argv.includes('--live')
const origin = live ? process.env.INKWELL_TEST_CHEST_ORIGIN : 'https://chest.example.test'
const source = live ? process.env.INKWELL_TEST_CHEST_SOURCE_FOLDER_ID : 'source-folder'
const destination = live ? process.env.INKWELL_TEST_CHEST_FILING_FOLDER_ID : 'filing-folder'
const sourceAccess = live ? process.env.INKWELL_TEST_CHEST_SOURCE_ACCESS_TOKEN : 'synthetic-inkwell-read'
const filingAccess = live ? process.env.INKWELL_TEST_CHEST_FILING_ACCESS_TOKEN : 'synthetic-inkwell-file'
const fixtureAccess = live ? process.env.INKWELL_TEST_CHEST_FIXTURE_ACCESS_TOKEN : 'synthetic-inkwell-fixture'
if (live) {
  assert.ok(origin && source && destination && sourceAccess && filingAccess && fixtureAccess,
    'Live Chest journey requires the local Chest origin, both folder IDs and the three private grant credentials.')
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname), 'Use a disposable local Chest installation.')
}
assert.notEqual(source, destination)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const folders = [source, destination].map(id => ({ id, kind: 'folder', name: id, spaceId: 'space-1' }))
const items = new Map(folders.map(folder => [folder.id, folder]))
const originals = new Map(), receipts = new Map()
const attempts = []
let lostResponse = false
const version = '2026-07-28'

// Normal verification uses Chest's documented MCP door at the network boundary.
// The live mode sends the same requests to a real local Chest with the same lost-response injection.
async function chestEdge(request) {
  const { jsonrpc, id, method, params: { name, arguments: args, _meta } } = await request.json()
  assert.equal(jsonrpc, '2.0')
  assert.equal(method, 'tools/call')
  assert.equal(request.headers.get('mcp-protocol-version'), '2026-07-28')
  assert.equal(request.headers.get('mcp-method'), method)
  assert.equal(request.headers.get('mcp-name'), name)
  assert.equal(_meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28')
  const token = request.headers.get('authorization')?.slice('Bearer '.length)
  const reply = structuredContent => Response.json({ jsonrpc, id, result: { isError: false, structuredContent } })
  switch (name) {
    case 'chest.items.get':
      assert.ok([sourceAccess, filingAccess, fixtureAccess].includes(token), 'Authorized Chest connection')
      return reply({ item: items.get(args.id) })
    case 'chest.items.list': {
      assert.equal(args.limit, 100)
      assert.equal(token === sourceAccess && args.parent === source || token === filingAccess && args.parent === destination, true)
      const children = [...items.values()].filter(item => item.parentId === args.parent)
      return reply(!args.cursor
        ? { items: [], nextCursor: `${args.parent}-second-page` }
        : { items: children, nextCursor: null })
    }
    case 'chest.files.read': {
      const item = items.get(args.id)
      assert.ok(token === sourceAccess && item.parentId === source || token === filingAccess && item.parentId === destination)
      assert.equal(args.version, item.currentVersion.id)
      return reply({ base64: originals.get(item.id).toString('base64'), sha256: item.currentVersion.sha256 })
    }
    case 'chest.files.upload': {
      assert.ok(token === fixtureAccess && args.parent === source || token === filingAccess && args.parent === destination)
      assert.equal(args.space, 'space-1')
      assert.equal(args.name, args.filename)
      const bytes = Buffer.from(args.base64, 'base64')
      assert.equal(args.size, bytes.length)
      assert.equal(args.checksum, hash(bytes))
      const prior = receipts.get(args.idempotency_key)
      if (prior) {
        assert.deepEqual(args, prior.args)
        return reply({ item: prior.item })
      }
      const id = crypto.randomUUID()
      const item = { id, kind: 'file', name: args.name, parentId: args.parent, currentVersion: { id: crypto.randomUUID(), sha256: args.checksum, size: args.size } }
      items.set(id, item)
      originals.set(id, bytes)
      receipts.set(args.idempotency_key, { args, item })
      return reply({ item })
    }
    default: throw new Error('Unexpected Chest tool')
  }
}
const chest = request => live ? fetch(request, { redirect: 'error', signal: AbortSignal.timeout(30_000) }) : chestEdge(request)

async function tool(token, name, args) {
  const id = crypto.randomUUID()
  const response = await chest(new Request(origin + '/mcp', {
    method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version, 'Mcp-Method': 'tools/call', 'Mcp-Name': name,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: {
      name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': version },
    } }),
  }))
  assert.equal(response.status, 200, name)
  const body = await response.json()
  assert.ok(body.id === id && body.result?.structuredContent && !body.result.isError, `Chest accepted ${name}`)
  return body.result.structuredContent
}
async function listDestination() {
  const matching = []
  let cursor
  do {
    const page = await tool(filingAccess, 'chest.items.list', { parent: destination, limit: 100, ...(cursor ? { cursor } : {}) })
    matching.push(...page.items)
    assert.ok(!page.nextCursor || page.nextCursor !== cursor)
    cursor = page.nextCursor
  } while (cursor)
  return matching
}
async function artifact(app, id, kind, cookie = app.owner) {
  const response = await fetch(`${app.origin}/api/inkwell/envelopes/${id}/artifacts/${kind}`, { headers: { cookie } })
  assert.equal(response.status, 200)
  return Buffer.from(await response.arrayBuffer())
}
async function member(app, role) {
  const email = `${role}@harbour.example`
  await app.call('/auth/invite', { cookie: app.owner, body: { email, role:role === 'admin' ? 'admin' : 'member', displayName: role }, status: 202 })
  const link = app.mail(email, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
  const { cookie } = await app.call('/auth/confirm', { body: { token: new URL(link).searchParams.get('token') }, status: 303 })
  if (role !== 'admin') {
    const { actor } = (await app.call('/api/inkwell', { cookie })).value
    await app.command('member.role', { operatorId: actor.id, role })
  }
  return cookie
}
function browserCookie(cookie, url) {
  const separator = cookie.indexOf('=')
  return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url }
}

const pdf = await PDFDocument.create()
const agreement = pdf.addPage([612, 792])
agreement.drawText('Harbour Studio - Chest agreement', { x: 50, y: 730, size: 16 })
agreement.drawText('{{signature:1}}', { x: 50, y: 620, size: 16 })
const fixture = Buffer.from(await pdf.save()), filename = `chest-agreement-${crypto.randomUUID()}.pdf`
const sourceFolder = await tool(fixtureAccess, 'chest.items.get', { id: source })
const sourceItem = sourceFolder.item ?? sourceFolder
const space = sourceItem.spaceId ?? sourceItem.space_id ?? sourceItem.space
const seeded = await tool(fixtureAccess, 'chest.files.upload', {
  parent: source, ...(space ? { space } : {}), name: filename, filename, size: fixture.length,
  checksum: hash(fixture), base64: fixture.toString('base64'), idempotency_key: crypto.randomUUID(),
})
const sourceId = (seeded.item ?? seeded.file ?? seeded).id

const app = await startInkwellWithMail({
  bindings: { CHEST_ORIGIN: origin, CHEST_SOURCE_FOLDER_ID: source, CHEST_SOURCE_ACCESS_TOKEN: sourceAccess, CHEST_FILING_ACCESS_TOKEN: filingAccess },
  networkEdge: async request => {
    if (new URL(request.url).origin !== origin) return
    assert.equal(new URL(request.url).pathname, '/mcp')
    const { params } = await request.clone().json()
    const response = await chest(request)
    if (params.name !== 'chest.files.upload') return response
    const args = params.arguments
    attempts.push({ name: args.name, key: args.idempotency_key })
    if (!lostResponse && response.ok && (await response.clone().json()).result?.structuredContent) {
      lostResponse = true
      await response.body?.cancel()
      return new Response(null, { status: 503 })
    }
    return response
  },
})
try {
  const path = '/api/inkwell/chest/sources'
  const sender = await member(app, 'sender'), viewer = await member(app, 'viewer'), admin = await member(app, 'admin')
  await app.call(path, { status: 401 })
  await app.call(path, { cookie: viewer, status: 403 })
  await app.call(path, { cookie: sender, body: { id: sourceId }, headers: { origin: 'https://outside.example' }, status: 403 })
  await app.call(path, { cookie: sender, body: { id: sourceId }, headers: { authorization: 'Bearer synthetic-inkwell-rejected' }, status: 403 })
  await app.call('/api/inkwell/filing', { cookie: sender, body: {}, status: 403 })
  if (!live) {
    const outside = { id: 'outside', kind: 'file', name: 'private.pdf', parentId: 'other-folder' }
    items.set(outside.id, outside)
    await app.call(path, { cookie: sender, body: { id: outside.id }, status: 404 })
    const changed = Buffer.from(fixture)
    changed[40] ^= 1
    originals.set(sourceId, changed)
    await app.call(path, { cookie: sender, body: { id: sourceId }, status: 502 })
    originals.set(sourceId, fixture)
  }

  const senderContext = await app.browser.newContext({ viewport: { width: 390, height: 844 } })
  await senderContext.addCookies([browserCookie(sender, app.origin)])
  const prepare = await senderContext.newPage()
  await prepare.goto(app.origin + '/app')
  await prepare.getByRole('button', { name: 'New envelope', exact: true }).click()
  await prepare.getByRole('button', { name: 'Browse Chest PDFs' }).click()
  const picker = prepare.getByRole('group', { name: 'Chest', exact: true })
  await expect(picker).toBeEnabled()
  if (!live) {
    await expect(picker.getByText('No PDFs on this page.')).toBeVisible()
    await picker.getByRole('button', { name: 'Next Chest page' }).click()
    await expect(picker.getByRole('option', { name: filename })).toHaveCount(1)
    await picker.getByRole('button', { name: 'Previous Chest page' }).click()
    await expect(picker.getByText('No PDFs on this page.')).toBeVisible()
    await picker.getByRole('button', { name: 'Next Chest page' }).click()
  }
  while (live && await picker.getByRole('option', { name: filename }).count() === 0) {
    await picker.getByRole('button', { name: 'Next Chest page' }).click()
    await expect(picker).toBeEnabled()
  }
  await picker.getByLabel('Chest PDF', { exact: true }).selectOption({ label: filename })
  await picker.getByRole('button', { name: 'Use Chest PDF' }).click()
  const title = filename.replace(/\.pdf$/, '')
  await expect(prepare.getByLabel('Envelope title')).toHaveValue(title)
  await prepare.getByRole('button', { name: 'Remove recipient 2' }).click()
  await prepare.getByLabel('Recipient 1 name').fill('Mara Quinn')
  await prepare.getByLabel('Recipient 1 email').fill('mara@harbour.example')
  await expect(prepare.getByText(/Placed 1 field from the document/)).toBeVisible()
  const prepared = prepare.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/inkwell/commands' &&
    response.request().postDataJSON()?.command === 'envelope.prepare')
  await prepare.getByRole('button', { name: 'Save prepared envelope' }).click()
  await prepare.getByRole('checkbox', { name: /I reviewed this envelope/ }).waitFor()
  const { result: draft } = await (await prepared).json()
  assert.deepEqual(await artifact(app, draft.id, 'document-0', sender), fixture, 'the saved source is the exact Chest original')
  const { id: templateId } = await app.command('template.from_envelope', { id: draft.id })
  await app.call('/api/inkwell/filing', { cookie: admin, status: 400,
    body: { commandId: crypto.randomUUID(), templateId, provider: 'chest', folder: destination, enabled: true, expectedVersion: 0 },
  })

  const context = await app.browser.newContext()
  await context.addCookies([browserCookie(admin, app.origin)])
  const settings = await context.newPage()
  await settings.goto(app.origin + '/app')
  await settings.getByRole('button', { name: 'Settings', exact: true }).click()
  const panel = settings.getByRole('region', { name: 'Automatic filing', exact: true })
  await panel.getByLabel('Filing template', { exact: true }).selectOption(templateId)
  await panel.getByLabel('Filing provider', { exact: true }).selectOption('chest')
  const folder = panel.getByLabel('Chest folder ID', { exact: true })
  await folder.fill(destination)
  await panel.getByRole('checkbox', { name: 'Enable automatic filing for this template and provider' }).check()
  const save = panel.getByRole('button', { name: 'Save filing rule' })
  await expect(save).toBeDisabled()
  const consent = panel.getByRole('checkbox', { name: /I authorize automatic transfer/ })
  await consent.check()
  await folder.fill(destination + '-unapproved')
  await expect(consent).not.toBeChecked()
  await expect(save).toBeDisabled()
  await folder.fill(destination)
  await consent.check()
  await save.click()
  await expect(panel.getByRole('status').filter({ hasText: 'Filing rule saved.' })).toBeVisible()

  const email = 'mara@harbour.example'
  const { id: envelopeId } = await app.command('template.use', { id: templateId, recipients: [{ name: 'Mara Quinn', email }] })
  assert.deepEqual(await artifact(app, envelopeId, 'document-0'), fixture)
  const { envelope } = (await app.call(`/api/inkwell/envelopes/${envelopeId}`, { cookie: app.owner })).value
  assert.equal(envelope.fields.length, 1)
  assert.equal(envelope.fields[0].origin, 'text_tag')
  await app.command('envelope.approve', { id: envelopeId, eligible: true })
  const signer = await app.verify(email)
  await app.call(signer.path + '/sign', { cookie: signer.cookie, body: {
    commandId: crypto.randomUUID(), values: { [envelope.fields[0].id]: 'Mara Quinn' },
    consent: true, adoption: { method: 'typed', style: 'sans' },
  } })
  assert.ok(lostResponse, 'Chest committed an upload before its response was lost')
  const refresh = panel.getByRole('button', { name: 'Refresh filing status' })
  await refresh.click()
  await expect(panel.getByText(/Unconfirmed; retry verifies/)).toHaveCount(1)
  const retry = panel.getByRole('button', { name: 'Retry filing', exact: true })
  if (!live) {
    const uncertain = [...items.values()].find(item => item.name === attempts[0].name)
    const original = originals.get(uncertain.id), version = uncertain.currentVersion
    originals.set(uncertain.id, fixture)
    uncertain.currentVersion = { ...version, sha256: hash(fixture), size: fixture.length }
    await app.call('/api/inkwell/filing/retry', { cookie: app.owner, body: { id: envelopeId } })
    const { jobs } = (await app.call('/api/inkwell/filing', { cookie: app.owner })).value
    const affected = jobs.find(job => uncertain.name === `inkwell-${job.envelope_id}-${job.kind}.pdf`)
    assert.equal(affected.state, 'uncertain')
    assert.equal(attempts.length, 2, 'conflicting bytes never cause another upload')
    originals.set(uncertain.id, original)
    uncertain.currentVersion = version
    receipts.clear()
  }
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(panel.getByText(/^Filed ·/)).toHaveCount(2)
  await app.call('/api/inkwell/filing/retry', { cookie: app.owner, body: { id: envelopeId } })
  assert.equal(attempts.length, 2, 'retry reconciles the existing file without another upload')
  assert.notEqual(attempts[0].key, attempts[1].key)

  const files = (await listDestination()).filter(item => item.name.startsWith(`inkwell-${envelopeId}-`))
  assert.deepEqual(files.map(item => item.name).sort(), ['certificate', 'signed'].map(kind => `inkwell-${envelopeId}-${kind}.pdf`))
  const { jobs } = (await app.call('/api/inkwell/filing', { cookie: app.owner })).value
  for (const kind of ['signed', 'certificate']) {
    const file = files.find(item => item.name === `inkwell-${envelopeId}-${kind}.pdf`)
    const detail = await tool(filingAccess, 'chest.items.get', { id: file.id })
    const item = detail.item ?? detail
    const current = item.currentVersion ?? item.current_version ?? item.version
    const version = item.currentVersionId ?? item.current_version_id ?? item.versionId ?? current?.id ?? current
    const remote = await tool(filingAccess, 'chest.files.read', { id: file.id, version })
    const stored = Buffer.from(remote.base64 ?? remote.bodyBase64 ?? remote.contentBase64, 'base64')
    const expected = hash(await artifact(app, envelopeId, kind))
    assert.equal(hash(stored), expected)
    assert.equal(current?.sha256 ?? item.sha256 ?? remote.sha256 ?? remote.checksum, expected)
    const job = jobs.find(job => job.envelope_id === envelopeId && job.kind === kind)
    assert.equal(job.sha256, expected)
    assert.equal(job.remote_id, file.id)
  }
  console.log(`Chest journey passed through ${live ? 'a local Chest installation' : 'the provider network fixture'}.`)
} finally {
  await app.close()
}
