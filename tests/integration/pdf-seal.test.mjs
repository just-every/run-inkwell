import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { harness } from '../harness.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const serviceUrl = 'https://pdf-seal.harbour.example/seal'
const run = (file, args, options) => execFileSync(file, args, {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  ...options,
})

test('RECORD-003: last signature publishes a PAdES seal accepted by Poppler, and changing one byte breaks it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'inkwell-seal-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const token = randomBytes(32).toString('hex')
  const password = randomBytes(32).toString('hex')
  const options = { cwd: directory, env: { ...process.env, PDF_SEAL_PKCS12_PASSWORD: password } }
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '2',
    '-subj', '/CN=Harbour Test Root', '-keyout', 'root.pem', '-out', 'root.crt'], options)
  run('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-noenc',
    '-subj', '/CN=Harbour Test Installation', '-keyout', 'signer.pem', '-out', 'signer.csr'], options)
  await writeFile(join(directory, 'signer.ext'), [
    'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature,nonRepudiation',
    'subjectKeyIdentifier=hash', 'authorityKeyIdentifier=keyid,issuer', '',
  ].join('\n'))
  run('openssl', ['x509', '-req', '-in', 'signer.csr', '-CA', 'root.crt', '-CAkey', 'root.pem',
    '-CAcreateserial', '-days', '1', '-extfile', 'signer.ext', '-out', 'signer.crt'], options)
  run('openssl', ['pkcs12', '-export', '-inkey', 'signer.pem', '-in', 'signer.crt', '-certfile', 'root.crt',
    '-out', 'signer.p12', '-passout', 'env:PDF_SEAL_PKCS12_PASSWORD'], options)
  const fingerprint = digest(run('openssl', ['x509', '-in', 'signer.crt', '-outform', 'DER'], { ...options, encoding: 'buffer' }))

  const processEnv = {
    ...options.env, PDF_SEAL_TOKEN: token, PDF_SEAL_PKCS12_FILE: join(directory, 'signer.p12'),
    PDF_SEAL_HOST: '127.0.0.1', PDF_SEAL_PORT: '0',
  }
  const service = spawn(process.env.INKWELL_SEAL_PYTHON ?? 'python3', ['services/pdf-seal/server.py'], {
    env: processEnv, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(service, 'exit')
  t.after(async () => {
    if (service.exitCode === null && !service.signalCode) service.kill()
    await exited.catch(() => {})
  })
  const lines = createInterface({ input: service.stdout })
  const [ready] = await Promise.race([
    once(lines, 'line', { signal: AbortSignal.timeout(10_000) }),
    exited.then(() => { throw new Error('PDF sealer exited during startup') }),
  ])
  lines.close()
  const local = `http://127.0.0.1:${/port (\d+)$/.exec(ready)[1]}/seal`
  assert.equal((await fetch(local, { method: 'POST' })).status, 401)

  let requests = 0
  let simulate = 'unavailable'
  const h = await harness({
    bindings: { PDF_SEAL_URL: serviceUrl, PDF_SEAL_TOKEN: token },
    async networkEdge(request) {
      const endpoint = new URL(request.url)
      if (endpoint.hostname !== new URL(serviceUrl).hostname) return
      assert.equal(endpoint.pathname, '/seal')
      requests++
      if (simulate === 'unavailable') return new Response(null, { status: 503 })
      const input = await request.arrayBuffer()
      if (simulate === 'malformed') {
        const fake = Buffer.concat([Buffer.from(input), Buffer.from('missing signature')])
        return new Response(fake, { headers: {
          'content-type': 'application/pdf', 'content-length': String(fake.length),
          'inkwell-signer-certificate-sha256': fingerprint,
        } })
      }
      return fetch(local, { method: 'POST', headers: {
        authorization: request.headers.get('authorization'), 'content-type': request.headers.get('content-type'),
      }, body: input })
    },
  })
  t.after(() => h.close())

  const signers = [
    { name: 'Ada Rivera', email: 'ada@harbour.example' },
    { name: 'Sam Patel', email: 'sam@harbour.example' },
  ]
  const pdfBase64 = async label => {
    const pdf = await PDFDocument.create()
    const page = pdf.addPage([595, 842])
    page.drawText(label, { x: 50, y: 780, font: await pdf.embedFont(StandardFonts.Helvetica) })
    return Buffer.from(await pdf.save()).toString('base64')
  }
  const documentInputs = [
    { filename: 'agreement.pdf', pdfBase64: await pdfBase64('Harbour synthetic agreement') },
    { filename: 'schedule.pdf', pdfBase64: await pdfBase64('Private schedule'), visibleTo: { signers: [1], copies: [] } },
  ]
  const signature = (signer, document) => ({
    id: `signature-${signer}-${document}`, label: 'Signature', type: 'signature',
    signer, document, page: 0, x: .1, y: .55 + signer * .13, width: .4, height: .07,
  })
  const { result: { id } } = await h.command('envelope.prepare', {
    title: 'Harbour synthetic agreement', documents: documentInputs, signers,
    fields: [signature(0, 0), signature(1, 0), signature(1, 1)],
  })
  const envelopePath = '/api/inkwell/envelopes/' + id
  const envelope = async () => (await h.post(envelopePath, undefined)).value.envelope
  await h.command('envelope.approve', { id, eligible: true })
  async function open(email) {
    const message = await h.mail(email, 'Please sign:')
    const path = '/api' + new URL(message.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
    await h.post(path + '/code', {}, '')
    const { text } = await h.mail(email, 'verification code')
    const { cookie } = await h.post(path + '/verify', { code: text.match(/\b\d{6}\b/)[0] }, '')
    await h.agree(path, cookie)
    return { path, cookie }
  }
  const ada = await open(signers[0].email)
  await h.post(ada.path + '/sign', {
    commandId: randomUUID(), consent: true, values: { 'signature-0-0': signers[0].name },
  }, ada.cookie)
  assert.equal(requests, 0, 'no sealing before the last routing step')
  const sam = await open(signers[1].email)
  const command = {
    commandId: randomUUID(), consent: true,
    values: { 'signature-1-0': signers[1].name, 'signature-1-1': signers[1].name },
  }

  for (const failure of ['unavailable', 'malformed']) {
    simulate = failure
    await h.post(sam.path + '/sign', command, sam.cookie, 503)
    const pending = await envelope()
    assert.equal(pending.status, 'awaiting_signature')
    assert.equal(pending.signers[1].signedAt, undefined)
    assert.equal(pending.pdfSeal, undefined)
    assert.equal(pending.events.some(event => event.action === 'envelope.completed'), false)
    await h.post(envelopePath + '/artifacts/signed', undefined, h.owner, 404)
    assert.equal(await h.mail(signers[1].email, 'Executed agreement:'), undefined)
  }

  simulate = null
  const completed = await h.post(sam.path + '/sign', command, sam.cookie)
  assert.equal(completed.value.result.status, 'completed')
  assert.equal(requests, 5, 'two failures followed by sealing the combined PDF and both components')
  await h.post(sam.path + '/sign', command, sam.cookie)
  assert.equal(requests, 5, 'a replay does not seal or publish another record')

  const signed = await h.post(envelopePath + '/artifacts/signed', undefined)
  const record = await envelope()
  assert.equal(record.signedSha256, digest(signed.bytes))
  assert.deepEqual(record.pdfSeal, { profile: 'PAdES-B-B', signerCertificateSha256: fingerprint })
  const completion = record.events.filter(event => event.action === 'envelope.completed')
  assert.equal(completion.length, 1)
  assert.deepEqual(completion[0].detail.pdfSeal, record.pdfSeal)
  assert.equal(completion[0].detail.signedSha256, record.signedSha256)
  assert.deepEqual((await h.post(sam.path + '/artifacts/signed', undefined, sam.cookie)).bytes, signed.bytes)
  await h.post(envelopePath + '/artifacts/signed', undefined, '', 401)

  const validate = async (name, bytes, valid) => {
    const filename = join(directory, name)
    await writeFile(filename, bytes)
    const report = run('pdfsig', ['-nocert', filename], { env: { ...process.env, LC_ALL: 'C' } })
    assert.match(report, /Signature Type: ETSI\.CAdES\.detached/)
    assert.match(report, /Signer Certificate Common Name: Harbour Test Installation/)
    assert.match(report, /Total document signed/)
    assert.match(report, valid ? /Signature Validation: Signature is Valid\./ : /Signature Validation: Digest Mismatch/)
    if (valid) {
      // Poppler identifies the signed ranges and extracts the embedded CMS. Verify its chain
      // independently against the generated root, then match the actual CMS signer's fingerprint.
      const [, firstEnd, secondStart, secondEnd] = /Signed Ranges: \[0 - (\d+)\], \[(\d+) - (\d+)\]/.exec(report)
      await writeFile(join(directory, 'signed-ranges.bin'), Buffer.concat([
        bytes.subarray(0, Number(firstEnd)), bytes.subarray(Number(secondStart), Number(secondEnd)),
      ]))
      run('pdfsig', ['-dump', filename], { cwd: directory })
      const cms = (await readdir(directory)).find(file => file.startsWith(name + '.sig'))
      assert.ok(cms, 'Poppler extracted the PDF signature')
      run('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', cms, '-content', 'signed-ranges.bin',
        '-CAfile', 'root.crt', '-purpose', 'any', '-signer', 'verified-signer.crt', '-out', 'verified-ranges.bin'], options)
      const certificate = run('openssl', ['x509', '-in', 'verified-signer.crt', '-outform', 'DER'],
        { ...options, encoding: 'buffer' })
      assert.equal(digest(certificate), fingerprint)
    }
  }
  await validate('executed.pdf', signed.bytes, true)
  const changed = signed.bytes.slice()
  changed[12] ^= 1 // The header's binary comment, outside /Contents and safe for the PDF parser.
  await validate('changed.pdf', changed, false)
  const scoped = await h.post(ada.path + '/artifacts/signed', undefined, ada.cookie)
  assert.equal((await PDFDocument.load(scoped.bytes)).getPageCount(), 1)
  await h.post(ada.path + '/artifacts/executed-1', undefined, ada.cookie, 404)
  const component = await h.post(ada.path + '/artifacts/executed-0', undefined, ada.cookie)
  assert.equal(digest(component.bytes), record.documents[0].signedSha256)
  await validate('component.pdf', component.bytes, true)

  for (const [bytes, match] of [[signed.bytes, true], [changed, false]]) {
    const response = await h.mf.dispatchFetch(h.origin + '/api/verify', {
      method: 'POST', headers: { 'content-type': 'application/pdf' }, body: bytes,
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).match, match)
  }
})
