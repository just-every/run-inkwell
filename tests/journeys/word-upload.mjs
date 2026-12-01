// PREP-001: the browser uses an actual LibreOffice conversion in the supplied networkless container.
// The test's network edge performs the HTTPS proxy's bearer check and forwards to its Unix socket.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { request as unixRequest } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { startInkwellWithMail } from './mail-worker.mjs'
import { screenshots } from './worker.mjs'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const agreement = await readFile(new URL('../fixtures/harbour-agreement.docx', import.meta.url))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const converterUrl = 'https://word.harbour.example/convert'
const credential = randomUUID()

await mkdir('.cache', { recursive: true })
const socketDir = await mkdtemp(resolve('.cache/word-'))
const socket = join(socketDir, 'converter.sock')
let app, container
let conversions = 0
let abandonedUploadId, lastOriginalPath, lastFingerprint

async function networkEdge(request) {
  if (request.url !== converterUrl) return
  assert.equal(request.method, 'POST')
  assert.ok(request.headers.get('authorization') === 'Bearer ' + credential, 'only the Worker sends the proxy credential')
  assert.equal(request.headers.get('content-type'), DOCX)
  const body = Buffer.from(await request.arrayBuffer())
  conversions++
  return new Promise((resolve, reject) => {
    const proxy = unixRequest({
      socketPath: socket, path: '/convert', method: 'POST',
      headers: { 'content-type': DOCX, 'content-length': body.length },
    }, async response => {
      try {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers }))
      } catch (error) { reject(error) }
    })
    proxy.on('error', reject)
    proxy.end(body)
  })
}

async function checkPreview(page) {
  await page.locator('.iw-pdf-page').first().scrollIntoViewIfNeeded()
  const canvas = page.locator('.iw-pdf-page[data-rendered] canvas').first()
  await expect(canvas).toBeVisible()
  assert.ok(await canvas.evaluate(element => {
    const pixels = element.getContext('2d').getImageData(0, 0, element.width, element.height).data
    let blue = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 40 && pixels[i + 1] > 115 && pixels[i + 1] < 165 && pixels[i + 2] > 190) blue++
    }
    return blue > 100
  }), 'the blue mark embedded in Word is rendered on the PDF canvas')
}
async function textItems(bytes) {
  const loading = getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    standardFontDataUrl: new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname,
  })
  const pdf = await loading.promise
  try {
    assert.equal(pdf.numPages, 1)
    return (await (await pdf.getPage(1)).getTextContent()).items.filter(item => item.str)
  } finally { await loading.destroy() }
}
async function checkTable(bytes) {
  const items = await textItems(bytes)
  const cell = name => {
    const item = items.find(item => item.str === name)
    assert.ok(item, `converted table cell ${name}`)
    return item.transform.slice(4)
  }
  const [left, top] = cell('Service'), [right, heading] = cell('Amount')
  const [leftBelow, bottom] = cell('Site survey'), [rightBelow, value] = cell('USD 420')
  assert.ok(left < right && Math.abs(top - heading) < 1 && top > bottom, 'PDF preserves the table rows and columns')
  assert.ok(Math.abs(left - leftBelow) < 1 && Math.abs(right - rightBelow) < 1 && Math.abs(bottom - value) < 1)
}

try {
  const image = execFileSync('docker', ['build', '-q', 'integrations/word-converter'], { encoding: 'utf8' }).trim()
  container = execFileSync('docker', [
    'run', '-d', '--init', '--user', `${process.getuid()}:${process.getgid()}`,
    '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', '768m', '--pids-limit', '64', '--cpus', '1',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=320m',
    '--mount', `type=bind,source=${socketDir},target=/run/inkwell`, image,
  ], { encoding: 'utf8' }).trim()
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await stat(socket).then(file => file.isSocket(), () => false)) { ready = true; break }
    await setTimeout(100)
  }
  if (!ready) {
    execFileSync('docker', ['logs', container], { stdio: 'inherit' })
    throw new Error('The isolated converter did not open its Unix socket.')
  }
  app = await startInkwellWithMail({
    bindings: { WORD_CONVERTER_URL: converterUrl, WORD_CONVERTER_TOKEN: credential },
    networkEdge,
  })
  const path = app.origin + '/api/inkwell/documents/word'
  const headers = { 'x-inkwell-filename': 'agreement.docx', origin: app.origin }
  assert.equal((await fetch(path, { method: 'POST', headers, body: agreement })).status, 401)
  assert.equal((await fetch(path, { method: 'POST', headers: { ...headers, cookie: app.owner, origin: 'https://other.example' }, body: agreement })).status, 403)
  assert.equal(conversions, 0, 'refused requests never reach the converter')

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const owner = await app.browser.newContext({ viewport: { width, height } })
    await owner.addCookies([app.ownerCookie()])
    const page = await owner.newPage()
    await page.addInitScript(() => {
      const fetchFromApp = window.fetch.bind(window)
      window.fetch = async (...args) => {
        const result = await fetchFromApp(...args)
        if (result.ok && new URL(result.url).pathname === '/api/inkwell/documents/word') {
          window.wordPreviewBytes = Array.from(new Uint8Array(await result.clone().arrayBuffer()))
        }
        return result
      }
    })
    await page.goto(app.origin + '/app')
    await page.getByRole('button', { name: 'New envelope', exact: true }).click()
    const upload = page.getByLabel('PDF or Word document', { exact: true })
    await expect(upload).toBeEnabled()
    if (width === 1440) {
      // A ZIP signature alone does not make an uploaded file a DOCX.
      await upload.setInputFiles({ name: 'broken.docx', mimeType: DOCX, buffer: Buffer.from([80, 75, 3, 4, 0]) })
      await expect(page.getByRole('alert')).toHaveText(/could not be converted/)
      await expect(page.getByRole('button', { name: 'Save prepared envelope' })).toBeDisabled()
    }
    const converted = page.waitForResponse(response => response.url() === path && response.request().method() === 'POST')
    await upload.setInputFiles({ name: 'Harbour agreement.docx', mimeType: DOCX, buffer: agreement })
    const preview = await converted
    assert.ok(preview.ok(), `conversion status ${preview.status()}`)
    assert.equal(preview.headers()['cache-control'], 'no-store')
    await expect(page.getByRole('status').filter({ hasText: 'Placed 1 field from the document' })).toBeVisible()
    const bytes = Buffer.from(await page.evaluate(() => window.wordPreviewBytes))
    const fingerprint = digest(bytes)
    await expect(page.getByRole('checkbox', { name: /Select field 1: Customer signature/ })).toBeVisible()
    await checkPreview(page)
    await checkTable(bytes)

    if (width === 390) {
      const offers = page.getByRole('region', { name: 'Matching templates' })
      await expect(offers).toContainText('Harbour Word template')
      await offers.getByRole('button', { name: 'Ignore' }).click()
      await expect(page.getByRole('checkbox', { name: /Select field 1: Customer signature/ })).toBeVisible()

      const added = page.waitForResponse(response => response.url() === path && response.request().method() === 'POST')
      await page.getByLabel('Additional PDF or Word document', { exact: true }).setInputFiles({
        name: 'Second agreement.docx', mimeType: DOCX, buffer: agreement,
      })
      abandonedUploadId = (await added).headers()['x-inkwell-upload-id']
      assert.ok(abandonedUploadId)
      await expect(page.getByRole('checkbox', { name: /Select field 2: Customer signature/ })).toBeVisible()
      await expect(offers).toContainText('Harbour Word template')
      await page.getByRole('button', { name: 'Remove Second agreement.pdf', exact: true }).click()
      await expect(offers).toHaveCount(0)
      await expect(page.getByRole('checkbox', { name: /Select field 2: Customer signature/ })).toHaveCount(0)
      await expect(page.getByRole('checkbox', { name: /Select field 1: Customer signature/ })).toBeVisible()
    }
    const title = `Harbour Word agreement ${width}`, email = `customer.${width}@harbour.example`
    await page.getByLabel('Envelope title').fill(title)
    await page.getByRole('button', { name: 'Remove recipient 2' }).click()
    await page.getByLabel('Recipient 1 name').fill('Mara Quinn')
    await page.getByLabel('Recipient 1 email').fill(email)
    await page.getByRole('button', { name: 'Save prepared envelope' }).click()
    const eligible = page.getByRole('checkbox', { name: /I reviewed this envelope/ })
    await expect(eligible).toBeVisible()
    const found = await (await page.request.get(app.origin + '/api/inkwell/envelopes?q=' + encodeURIComponent(title))).json()
    const id = found.envelopes.find(item => item.title === title).id
    const recordPath = `${app.origin}/api/inkwell/envelopes/${id}`
    const { envelope } = await (await page.request.get(recordPath)).json()
    assert.equal(envelope.filename, 'Harbour agreement.pdf')
    assert.equal(envelope.originalSha256, fingerprint)
    assert.equal(envelope.documents[0].sha256, fingerprint)
    assert.deepEqual(envelope.fields.map(field => [field.type, field.name, field.signer]), [['signature', 'Customer signature', 0]])
    const stored = await page.request.get(recordPath + '/artifacts/original')
    assert.equal(digest(await stored.body()), fingerprint)
    lastOriginalPath = recordPath + '/artifacts/original'
    lastFingerprint = fingerprint

    await eligible.check()
    await page.getByRole('button', { name: 'Approve and invite first recipient' }).click()
    await expect.poll(() => Boolean(app.mail(email, 'Please sign:'))).toBe(true)
    const invitation = app.mail(email, 'Please sign:').text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]
    const signer = await app.browser.newContext({ viewport: { width, height } })
    const sign = await signer.newPage()
    await sign.goto(invitation)
    await sign.getByRole('button', { name: 'Email me a code', exact: true }).click()
    const code = sign.getByLabel('Email verification code', { exact: true })
    await expect(code).toBeVisible()
    await code.fill(app.mail(email, 'Your Inkwell verification code').text.match(/\b\d{6}\b/)[0])
    await sign.getByRole('button', { name: 'Verify code', exact: true }).click()
    await sign.getByRole('checkbox', { name: /I have read the electronic record/ }).check()
    const documentResponse = sign.waitForResponse(response => new URL(response.url()).pathname.endsWith('/document'))
    await sign.getByRole('button', { name: 'Agree and continue', exact: true }).click()
    const signerPdf = await documentResponse
    assert.ok(signerPdf.ok(), 'the signer can open the PDF after verifying and consenting')
    await checkPreview(sign)
    const signerDocument = await sign.request.get(signerPdf.url())
    assert.ok(signerDocument.ok())
    assert.equal(digest(await signerDocument.body()), fingerprint)
    const guide = sign.getByRole('group', { name: 'Guided signing' })
    await guide.getByRole('button', { name: 'Start', exact: true }).click()
    await guide.getByLabel(/Customer signature/).fill('Mara Quinn')
    await guide.getByRole('button', { name: 'Next', exact: true }).click()
    await sign.getByRole('checkbox', { name: /consent to electronic signatures/ }).check()
    await sign.getByRole('button', { name: 'Sign document', exact: true }).click()
    await expect(sign.getByRole('heading', { name: 'All signatures are complete.' })).toBeVisible()
    const signed = await page.request.get(recordPath + '/artifacts/signed')
    assert.ok(signed.ok(), `executed PDF status ${signed.status()}`)
    const executed = await signed.body()
    assert.ok(executed.length > 0, 'the executed PDF includes bytes')
    const signedText = (await textItems(executed)).map(item => item.str).join(' ')
    assert.match(signedText, /Mara Quinn/)
    const verified = await page.request.get(recordPath + '/verify')
    assert.equal((await verified.json()).ok, true)
    if (width === 1440) await app.command('template.from_envelope', { id, title: 'Harbour Word template' })
    await signer.close()
    await owner.close()
  }
  assert.equal(conversions, 4, 'each Word selection requests conversion once')
  const otherEmail = 'other-sender@harbour.example'
  await app.call('/auth/invite', { body: { email: otherEmail, displayName: 'Other Sender', role: 'member' }, cookie: app.owner, status: 202 })
  const confirmation = new URL(app.mail(otherEmail, '').text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  const other = (await app.call('/auth/confirm', { body: { token: confirmation.searchParams.get('token') }, status: 303 })).cookie
  const { value: { actor: otherActor } } = await app.call('/api/inkwell', { cookie: other })
  await app.command('member.role', { operatorId: otherActor.id, role: 'sender' })
  const fields = '/api/inkwell/documents/fields', body = { uploadId: abandonedUploadId }
  await app.call(fields, { body, cookie: app.owner })
  await app.call(fields, { body, cookie: other, status: 404 })
  await app.call('/api/inkwell/templates/match', { body, cookie: other, status: 404 })
  const { value: pdfUpload } = await app.call('/api/inkwell/documents/uploads', {
    body: { filename: 'unfinished.pdf', bytes: 100 }, cookie: app.owner,
  })
  const expiry = await app.db.prepare('SELECT expires_at FROM iw_pdf_uploads WHERE id=?').bind(abandonedUploadId).first()
  await app.scheduled(expiry.expires_at - 1)
  await app.call(fields, { body, cookie: app.owner })
  await app.scheduled(expiry.expires_at)
  await app.call(fields, { body, cookie: app.owner, status: 404 })
  await app.call(fields, { body: { uploadId: pdfUpload.id }, cookie: app.owner, status: 409 })
  assert.equal(await app.db.prepare('SELECT 1 FROM iw_pdf_upload_parts WHERE upload_id=?').bind(abandonedUploadId).first(), null)
  const saved = await fetch(lastOriginalPath, { headers: { cookie: app.owner } })
  assert.equal(saved.status, 200)
  assert.equal(digest(Buffer.from(await saved.arrayBuffer())), lastFingerprint, 'cleanup preserves the fingerprinted original')
  console.log('PREP-001 passed at 1440 and 390: real DOCX conversion, table and image preview, automatic signature, template offer and matching PDF fingerprints')
} catch (error) {
  if (app) await screenshots(app.browser, 'word-upload-failure')
  throw error
} finally {
  try { await app?.close() } finally {
    if (container) execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
    await rm(socketDir, { recursive: true, force: true })
  }
}
