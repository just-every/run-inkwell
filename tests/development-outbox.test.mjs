import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'
import { developmentOutboxResponse } from '../src/mail.server.mjs'

test('the local outbox requires its configured Host', async () => {
 const key = randomBytes(32).toString('base64url')
 const origin = 'http://localhost:8787'
 const env = { AUTH_ORIGIN: origin, AUTH_LOCAL: 'true', MAIL_PROVIDER: 'development', RER_DEV_KEY: key }
 const request = host => new Request(origin + '/__dev/outbox', { method: 'HEAD', headers: { host, 'x-rer-dev-key': key } })
 assert.equal((await developmentOutboxResponse(request('localhost:8787'), env)).status, 200)
 assert.equal((await developmentOutboxResponse(request('localhost:8788'), env)).status, 404)
})

for (const demo of [false, true]) {
 test(`local ${demo ? 'demo' : 'dev'} captures a signing invitation and code without outbound requests`, async () => {
  const key = randomBytes(32).toString('base64url')
  const bindings = { RER_DEV_KEY: key, ...(demo ? { RER_DEMO: '1' } : {}) }
  let outboundRequests = 0
  const h = await harness({
   mailProvider: 'development', bindings,
   networkEdge: () => {
    outboundRequests++
    return new Response(null, { status: 502 })
   },
  })
  try {
   const outbox = '/__dev/outbox'
   const { cookie: gate } = await h.post('/__dev/key', { key }, '', 204)
   await h.command('account.completed_copies', { delivery: 'attachment' })
   const pdf = await PDFDocument.create()
   pdf.addPage([595, 842])
   await pdf.attach(randomBytes(1_700_000), 'fixture.bin')
   const signer = { name: 'Priya Shah', email: 'priya@harbour.example' }
   const { result: { id } } = await h.command('envelope.prepare', {
    title: 'Harbour agreement',
    filename: 'agreement.pdf',
    pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    signers: [signer],
    fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .07 }],
    message: '<script>message text</script>',
   })
   assert.match((await h.send(outbox, undefined, gate)).value, /No messages yet/)
   const { result } = await h.command('envelope.approve', { id, eligible: true })
   assert.equal(result.status, 'awaiting_signature')
   assert.equal(result.invitations, undefined)
   assert.equal((await h.send(outbox)).status, 404)
   const otherKey = randomBytes(32).toString('base64url')
   assert.equal((await h.send(outbox, undefined, '', { 'x-rer-dev-key': otherKey })).status, 404)
   assert.equal((await h.send(outbox, undefined, h.owner)).status, 404)
   assert.equal((await h.send(outbox, undefined, gate, { 'sec-fetch-site': 'cross-site' })).status, 404)

   const invitation = await h.send(outbox, undefined, gate)
   assert.equal(invitation.status, 200)
   assert.equal(invitation.headers.get('cache-control'), 'no-store')
   assert.ok(invitation.value.includes('Please sign: Harbour agreement'))
   assert.ok(invitation.value.includes(signer.email))
   assert.ok(invitation.value.includes('&lt;script&gt;message text&lt;/script&gt;'))
   const link = /href="(http:\/\/[^"]+\/sign\/[^"]+)"/.exec(invitation.value)?.[1]
   assert.ok(link, 'the outbox contains a clickable signing link')
   assert.equal(new URL(link).origin, h.origin)
   const path = '/api' + new URL(link).pathname
   assert.equal((await h.send(path)).value.mailSuppressed, false)
   await h.post(path + '/code', {}, '')

   const verification = await h.send(outbox, undefined, gate)
   const code = /verification code is (\d{6})\b/.exec(verification.value)?.[1]
   assert.ok(code, 'the signer’s verification code appears in the outbox')
   const verified = await h.post(path + '/verify', { code }, '')
   await h.agree(path, verified.cookie)
   assert.equal((await h.send(path + '/document', undefined, verified.cookie)).status, 200)

   const { results: deliveries } = await h.db.prepare('SELECT kind, state, provider FROM iw_mail WHERE envelope_id=? ORDER BY created_at').bind(id).all()
   assert.deepEqual(deliveries.map(({ kind, state, provider }) => [kind, state, provider]), [
    ['invitation', 'sent', 'development'],
    ['code', 'sent', 'development'],
   ])

   const signed = await h.post(path + '/sign', { values: { signature: signer.name }, consent: true, commandId: crypto.randomUUID() }, verified.cookie)
   assert.equal(signed.value.result.status, 'completed')
   const copies = await h.send(outbox, undefined, gate)
   const copyLink = /href="(http:\/\/[^"]+\/copy\/[^"]+)"/.exec(copies.value)?.[1]
   assert.ok(copyLink, 'the local outbox offers a usable link for the completed copy')
   const copyPath = '/api' + new URL(copyLink).pathname
   assert.equal((await h.send(copyPath + '/code', {})).status, 200)
   const copyVerification = await h.send(outbox, undefined, gate)
   const copyCode = /code to open the completed copy of Harbour agreement is (\d{6})/.exec(copyVerification.value)?.[1]
   assert.ok(copyCode, 'the completed copy verification code appears in the local outbox')
   const copy = await h.send(copyPath + '/verify', { code: copyCode })
   assert.equal(copy.status, 200)
   const executed = await h.send(copyPath + '/artifacts/signed', undefined, copy.cookie)
   assert.equal(executed.status, 200)
   assert.ok(executed.bytes.length > 1_500_000, 'the completed PDF would exceed the outbox row limit after encoding')
   assert.equal(outboundRequests, 0)
  } finally { await h.close() }
 })
}
