import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { promisify } from 'node:util'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const run = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

async function sealService(t) {
  const directory = await mkdtemp(join(tmpdir(), 'inkwell-seal-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rootCert = join(directory, 'root.pem'), rootKey = join(directory, 'root-key.pem')
  const key = join(directory, 'seal-key.pem'), request = join(directory, 'seal.csr')
  const certificate = join(directory, 'seal.pem'), extensions = join(directory, 'extensions')
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=Inkwell Test Root', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign', '-keyout', rootKey, '-out', rootCert])
  await run('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes',
    '-subj', '/CN=Inkwell Test Seal', '-keyout', key, '-out', request])
  await writeFile(extensions, 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\n')
  await run('openssl', ['x509', '-req', '-in', request, '-CA', rootCert, '-CAkey', rootKey,
    '-set_serial', '1', '-days', '1', '-extfile', extensions, '-out', certificate])
  const fingerprint = async file => digest((await run('openssl',
    ['x509', '-in', file, '-outform', 'DER'], { encoding: 'buffer' })).stdout)
  const certificateSha256 = await fingerprint(certificate)

  const token = randomBytes(32).toString('hex')
  const worker = spawn(process.env.INKWELL_SEAL_PYTHON || 'python3', ['services/pdf-seal/server.py'], {
    env: {
      PATH: process.env.PATH,
      INKWELL_PDF_SEAL_TOKEN: token,
      INKWELL_PDF_SEAL_KEY: key,
      INKWELL_PDF_SEAL_CERT: certificate,
      INKWELL_PDF_SEAL_CHAIN: rootCert,
      INKWELL_PDF_SEAL_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(worker, 'close')
  t.after(async () => {
    worker.kill()
    await closed
  })
  const output = createInterface({ input: worker.stdout })
  const [line] = await Promise.race([
    once(output, 'line', { signal: AbortSignal.timeout(10_000) }),
    closed.then(([code]) => { throw new Error(`PDF sealing service exited before startup (${code}).`) }),
  ])
  const port = /^Inkwell PDF seal ready on port (\d+)$/.exec(line)?.[1]
  assert.ok(port, 'the isolated PDF sealing process is ready')
  return {
    token, certificateSha256, url: `http://127.0.0.1:${port}/seal`,
    async validate(name, bytes) {
      const file = join(directory, `${name}.pdf`)
      await writeFile(file, bytes)
      const { stdout } = await run('pdfsig', ['-nocert', file])
      return stdout
    },
    async text(name) {
      return (await run('pdftotext', [join(directory, `${name}.pdf`), '-'])).stdout
    },
    async validateTrust(bytes, validation) {
      // Poppler validates the PDF byte ranges. OpenSSL verifies the CMS and its chain against the test root.
      const ranges = /Signed Ranges: \[0 - (\d+)\], \[(\d+) - (\d+)\]/.exec(validation)
      assert.ok(ranges)
      const [start, end, length] = ranges.slice(1).map(Number)
      assert.equal(length, bytes.length)
      const cms = join(directory, 'seal.der'), content = join(directory, 'signed-ranges')
      const actualSigner = join(directory, 'verified-signer.pem')
      const hex = Buffer.from(bytes.subarray(start + 1, end - 1)).toString('ascii')
      await writeFile(cms, Buffer.from(hex, 'hex'))
      await writeFile(content, Buffer.concat([bytes.subarray(0, start), bytes.subarray(end)]))
      await run('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', cms,
        '-content', content, '-CAfile', rootCert, '-purpose', 'any', '-signer', actualSigner, '-out', '/dev/null'])
      return fingerprint(actualSigner)
    },
  }
}

async function openSigner(h, person) {
  const message = await h.mail(person.email, 'Please sign:')
  const path = '/api' + new URL(message.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
  await h.post(path + '/code', {}, '')
  const code = (await h.mail(person.email, 'verification code')).text.match(/\b\d{6}\b/)[0]
  const { cookie } = await h.post(path + '/verify', { code }, '')
  await h.agree(path, cookie)
  return { path, cookie }
}

test('RECORD-003: final signing publishes a trusted PAdES seal, and an independent PDF validator rejects a one-byte edit', async t => {
  const service = await sealService(t)
  const endpoint = 'https://seal.harbour.example/seal'
  const sealed = []
  let attempts = 0, response = 'outage', serviceStatus, rotateOnComponent = false
  const h = await harness({
    bindings: { INKWELL_PDF_SEAL_URL: endpoint, INKWELL_PDF_SEAL_TOKEN: service.token },
    async networkEdge(request) {
      const url = new URL(request.url)
      if (url.hostname !== 'seal.harbour.example') return
      assert.equal(url.pathname, '/seal')
      attempts++
      const input = await request.arrayBuffer()
      if (response === 'outage') return new Response(null, { status: 503 })
      if (response === 'echo') return new Response(input, { headers: { 'content-type': 'application/pdf' } })
      const headers = {
        authorization: request.headers.get('authorization'),
        'content-type': request.headers.get('content-type'),
      }
      const result = await fetch(service.url, { method: 'POST', headers, body: input, redirect: 'error' })
      serviceStatus = result.status
      const bytes = await result.arrayBuffer()
      const resultHeaders = new Headers(result.headers)
      if (response === 'unsigned-trailer' && result.ok) {
        const appended = Buffer.concat([Buffer.from(bytes), Buffer.from('\n% Unsigned extra bytes\n')])
        resultHeaders.set('content-length', String(appended.length))
        return new Response(appended, { status: result.status, headers: resultHeaders })
      }
      if (response === 'rotated') {
        if (rotateOnComponent) resultHeaders.set('inkwell-signer-certificate-sha256', 'a'.repeat(64))
        rotateOnComponent = true
      }
      if (result.ok && response === 'seal') sealed.push(Buffer.from(bytes))
      return new Response(bytes, { status: result.status, headers: resultHeaders })
    },
  })
  t.after(() => h.close())
  assert.equal((await fetch(service.url, { method: 'POST' })).status, 401, 'an unauthenticated caller cannot seal')

  const signers = [
    { name: 'Priya Shah', email: 'priya@harbour.example', order: 1 },
    { name: 'Alex Morgan', email: 'alex@harbour.example', order: 2 },
  ]
  const documents = await Promise.all([0, 1, 2].map(async index => {
    const pdf = await PDFDocument.create()
    pdf.addPage().drawText(`Synthetic contract section ${index + 1}`)
    return {
      filename: `section-${index + 1}.pdf`, pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
      mode: index === 2 ? 'view' : 'sign',
      visibleTo: { signers: [index % 2], copies: [] },
    }
  }))
  const fields = signers.map((_, signer) => ({
    id: `signature-${signer}`, label: 'Signature', type: 'signature', signer,
    document: signer, documentPage: 0, x: .1, y: .55, width: .4, height: .07,
  }))
  const { result: { id } } = await h.command('envelope.prepare', { title: 'Synthetic sealed agreement', documents, signers, fields })
  await h.command('envelope.approve', { id, eligible: true })
  const base = '/api/inkwell/envelopes/' + id
  const stored = async () => (await h.send(base, undefined, h.owner)).value.envelope
  const sign = signer => ({
    values: { [`signature-${signer}`]: signers[signer].name },
    consent: true, commandId: crypto.randomUUID(),
  })
  const first = await openSigner(h, signers[0])
  await h.post(first.path + '/sign', sign(0), first.cookie)
  assert.equal(attempts, 0, 'an earlier signature does not send a PDF to the service')
  const final = await openSigner(h, signers[1])
  const finalSign = sign(1)
  for (const failure of ['outage', 'echo', 'unsigned-trailer', 'rotated']) {
    response = failure
    const mailCount = h.sent()
    await h.post(final.path + '/sign', finalSign, final.cookie, 503)
    const envelope = await stored()
    assert.equal(envelope.status, 'awaiting_signature')
    assert.equal(envelope.signers[1].signedAt, undefined)
    assert.equal(envelope.events.some(event => event.action === 'envelope.completed'), false)
    assert.equal((await h.send(base + '/artifacts/signed', undefined, h.owner)).status, 404)
    assert.equal(h.sent(), mailCount)
  }
  response = 'seal'
  const completed = await h.send(final.path + '/sign', finalSign, final.cookie)
  assert.equal(completed.status, 200, `completion succeeds after ${attempts} sealing requests (${sealed.length} successful, last service status ${serviceStatus})`)
  assert.equal(completed.value.result.status, 'completed')
  const replay = await h.post(final.path + '/sign', finalSign, final.cookie)
  assert.deepEqual(replay.value, completed.value)
  assert.equal(sealed.length, 4, 'completion seals the combined PDF and every component once')

  const envelope = await stored()
  const download = await h.send(base + '/artifacts/signed', undefined, h.owner)
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(download.bytes), sealed[0])
  assert.equal(envelope.signedSha256, digest(download.bytes))
  assert.ok(envelope.pdfSeal.sourceBytes < download.bytes.length)
  assert.equal(envelope.pdfSeal.signerCertificateSha256, service.certificateSha256)
  assert.deepEqual(envelope.events.find(event => event.action === 'envelope.completed').detail.pdfSeal, envelope.pdfSeal)
  assert.equal((await h.send(base + '/verify', undefined, h.owner)).value.ok, true)
  assert.equal((await h.send(base + '/artifacts/signed')).status, 401)

  const validSeal = async (name, bytes) => {
    const validation = await service.validate(name, bytes)
    assert.match(validation, /Signer Certificate Common Name: Inkwell Test Seal/)
    assert.match(validation, /Signature Type: ETSI\.CAdES\.detached/)
    assert.match(validation, /Total document signed/)
    assert.match(validation, /Signature Validation: Signature is Valid/)
    return validation
  }
  const actualFingerprint = await service.validateTrust(download.bytes, await validSeal('executed', download.bytes))
  assert.equal(actualFingerprint, envelope.pdfSeal.signerCertificateSha256)
  const changed = download.bytes.slice()
  changed[12] ^= 1 // Change a byte in the signed PDF header comment, leaving the PDF and CMS parseable.
  assert.match(await service.validate('altered', changed), /Signature Validation: Digest Mismatch/i)

  const publicCheck = async bytes => (await h.mf.dispatchFetch(h.origin + '/api/verify', {
    method: 'POST', headers: { 'content-type': 'application/pdf' }, body: bytes,
  })).json()
  assert.equal((await publicCheck(download.bytes)).match, true)
  assert.equal((await publicCheck(changed)).match, false)

  const component = await h.send(final.path + '/artifacts/executed-1', undefined, final.cookie)
  assert.equal(component.status, 200)
  assert.deepEqual(Buffer.from(component.bytes), sealed[2])
  assert.equal(envelope.documents[1].signedSha256, digest(component.bytes))
  await validSeal('component', component.bytes)
  assert.equal((await h.send(final.path + '/artifacts/executed-0', undefined, final.cookie)).status, 404)

  const projected = await h.send(first.path + '/artifacts/signed', undefined, first.cookie)
  assert.equal(projected.status, 200)
  await validSeal('projected', projected.bytes)
  const visibleText = await service.text('projected')
  assert.match(visibleText, /Synthetic contract section 1/)
  assert.match(visibleText, /Synthetic contract section 3/)
  assert.doesNotMatch(visibleText, /Synthetic contract section 2|Alex Morgan/)

  response = 'outage'
  const attemptsBeforeDownload = attempts
  const scoped = await h.send(final.path + '/artifacts/signed', undefined, final.cookie)
  assert.equal(scoped.status, 200)
  assert.deepEqual(scoped.bytes, component.bytes, 'when a component covers the permitted pages, return its stored seal')
  assert.equal(attempts, attemptsBeforeDownload, 'the stored seal is available independently of the service')

  const archive = await h.send('/api/inkwell/archive', undefined, h.owner)
  assert.equal(archive.status, 200)
  const restored = await harness()
  t.after(() => restored.close())
  await restored.post('/api/inkwell/archive/restore', { archive: archive.value })
  const restoredEnvelope = (await restored.send(base, undefined, restored.owner)).value.envelope
  assert.deepEqual(restoredEnvelope.pdfSeal, envelope.pdfSeal)
  assert.equal((await restored.send(base + '/verify', undefined, restored.owner)).value.ok, true)
  const restoredDownload = await restored.send(base + '/artifacts/signed', undefined, restored.owner)
  assert.deepEqual(restoredDownload.bytes, download.bytes)
  const restoredComponent = await restored.send(base + '/artifacts/executed-1', undefined, restored.owner)
  assert.deepEqual(restoredComponent.bytes, component.bytes)
})
