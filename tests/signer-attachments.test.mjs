import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

async function documentBytes() {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  return new Uint8Array(await pdf.save())
}

async function signerSession(h, email) {
  const invite = await h.mail(email, 'Please sign:')
  const path = '/api' + new URL(invite.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname
  await h.post(path + '/code', {}, '')
  const code = (await h.mail(email, 'verification code')).text.match(/\b\d{6}\b/)[0]
  const cookie = (await h.post(path + '/verify', { code }, '')).cookie
  await h.agree(path, cookie)
  return { path, cookie }
}

test('PREP-003: attachment fields enforce signing, byte custody and recipient boundaries', async () => {
  const h = await harness()
  try {
    const pdf = await documentBytes()
    const photo = await readFile(new URL('./fixtures/signature.jpg', import.meta.url))
    const field = (id, type, signer, y, extra = {}) => ({ id, label: id, type, signer, page: 0, x: .1, y, width: .7, height: .05, ...extra })
    const signers = [{ name: 'First Signer', email: 'first@example.com' }, { name: 'Second Signer', email: 'second@example.com' }]
    const fields = [field('first', 'signature', 0, .2), field('proof', 'attachment', 0, .3), field('optional', 'attachment', 0, .4, { required: false }), field('second', 'signature', 1, .5)]
    const { id } = (await h.command('envelope.prepare', { title: 'Attachment agreement', filename: 'agreement.pdf', pdfBase64: Buffer.from(pdf).toString('base64'), fields, signers })).result
    await h.command('envelope.approve', { id, eligible: true })
    const first = await signerSession(h, signers[0].email)
    const upload = async (body, mediaType, status, cookie = first.cookie, field = 'proof') => {
      const response = await h.mf.dispatchFetch(h.origin + first.path + '/attachments/' + field, { method: 'PUT', headers: { cookie, origin: h.origin, 'content-type': mediaType }, body })
      const value = await response.json()
      assert.equal(response.status, status, JSON.stringify(value))
      return value
    }
    const signing = { values: { first: 'First Signer' }, consent: true, commandId: crypto.randomUUID() }
    await h.post(first.path + '/progress', { values: { proof: 'a'.repeat(64) } }, first.cookie)
    await h.post(first.path + '/sign', signing, first.cookie, 400)
    await upload(pdf, 'application/pdf', 401, '')
    await upload(new Uint8Array(), 'application/pdf', 400)
    await upload(new Uint8Array(2 * 1024 * 1024 + 1), 'application/pdf', 413)
    await upload(pdf, 'image/png', 415)
    const pngChunk = (type, data) => {
      const chunk = Buffer.alloc(data.length + 12)
      chunk.writeUInt32BE(data.length)
      chunk.write(type, 4)
      data.copy(chunk, 8)
      chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
      return chunk
    }
    const header = pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]))
    const pixels = pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 100, 100])))
    const end = pngChunk('IEND', Buffer.alloc(0))
    const comment = Buffer.alloc(2 * 1024 * 1024 - 8 - header.length - pixels.length - end.length - 12, 65)
    comment.write('Comment\0')
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), header, pixels, pngChunk('tEXt', comment), end])
    const boundary = await upload(png, 'image/png', 200, first.cookie, 'optional')
    assert.equal(boundary.file.bytes, 2 * 1024 * 1024)
    await upload(png.subarray(0, -12), 'image/png', 415)
    const removed = await h.mf.dispatchFetch(h.origin + first.path + '/attachments/optional', { method: 'DELETE', headers: { origin: h.origin, cookie: first.cookie } })
    assert.equal(removed.status, 200)
    assert.equal((await h.send(first.path, undefined, first.cookie)).value.progress.optional, undefined)
    await upload(pdf.subarray(0, -20), 'application/pdf', 415)
    await upload(photo.subarray(0, -5), 'image/jpeg', 415)
    const { file: original } = await upload(photo, 'image/jpeg', 200)
    const unsignedArchive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    assert.ok(!unsignedArchive.ndjson.includes(original.sha256), 'unsigned uploads stay out of archives')
    const { file } = await upload(pdf, 'application/pdf', 200)
    assert.equal(file.sha256, createHash('sha256').update(pdf).digest('hex'))
    assert.equal(file.bytes, pdf.length)
    await h.post(first.path + '/sign', { ...signing, values: { ...signing.values, proof: original.sha256 } }, first.cookie, 409)
    const record = '/api/inkwell/envelopes/' + id + '/attachments/proof'
    assert.equal((await h.send(record, undefined, h.owner)).status, 404)
    assert.equal((await h.send(first.path + '/attachments/proof', undefined, first.cookie)).status, 404)
    assert.equal((await h.send(first.path, undefined, first.cookie)).value.progress.proof, file.sha256)
    await h.post(first.path + '/sign', { ...signing, values: { ...signing.values, proof: file.sha256 } }, first.cookie)
    await upload(photo, 'image/jpeg', 409)
    const second = await signerSession(h, signers[1].email)
    assert.equal((await h.send(second.path + '/attachments/proof', undefined, second.cookie)).status, 404)
    await h.post(second.path + '/sign', { values: { second: 'Second Signer' }, consent: true, commandId: crypto.randomUUID() }, second.cookie)
    const signed = await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)
    assert.deepEqual(signed.value.envelope.events.find(event => event.action === 'signer.signed').detail.attachments, [file])
    for (const [path, cookie] of [[record, h.owner], [first.path + '/attachments/proof', first.cookie]]) {
      const response = await h.send(path, undefined, cookie)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'application/pdf')
      assert.match(response.headers.get('content-disposition'), new RegExp('proof-' + file.sha256.slice(0, 8) + '\\.pdf$'))
      assert.deepEqual(response.bytes, pdf)
    }
    assert.equal((await h.send(record)).status, 401)
    assert.equal((await h.send(second.path + '/attachments/proof', undefined, second.cookie)).status, 404)
    const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const fresh = await harness()
    try {
      await fresh.post('/api/inkwell/archive/restore', { archive })
      const restored = await fresh.send(record, undefined, fresh.owner)
      assert.equal(restored.status, 200)
      assert.deepEqual(restored.bytes, pdf)
    } finally { await fresh.close() }

    // Corrupt storage without changing the recorded hash. Read and staging both refuse it.
    const tampered = pdf.slice()
    tampered[tampered.length - 1] ^= 1
    await h.db.prepare("UPDATE iw_blobs SET data=? WHERE envelope_id=? AND kind='attachment-proof' AND part=0").bind(tampered.buffer, id).run()
    assert.equal((await h.send(record, undefined, h.owner)).status, 503)
    assert.equal((await h.send('/api/inkwell/envelopes/' + id + '/verify', undefined, h.owner)).value.ok, false)
    const damaged = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const empty = await harness()
    try {
      const response = await empty.send('/api/inkwell/archive/restore', { archive: damaged }, empty.owner)
      assert.ok([400, 409].includes(response.status))
      assert.equal((await empty.send(record, undefined, empty.owner)).status, 404)
    } finally { await empty.close() }

    await h.db.prepare("UPDATE iw_blobs SET data=? WHERE envelope_id=? AND kind='attachment-proof' AND part=0").bind(pdf.buffer, id).run()
    await h.command('envelope.hold', { id, reason: 'Keep signer evidence' })
    await h.post('/api/inkwell/erase', { id, confirmation: 'ERASE' }, h.owner, 409)
    assert.deepEqual((await h.send(record, undefined, h.owner)).bytes, pdf)
    await h.command('envelope.lift_hold', { id })
    await h.post('/api/inkwell/erase', { id, confirmation: 'ERASE' })
    assert.equal((await h.send(record, undefined, h.owner)).status, 404)
    const laterJournal = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const fenced = await harness()
    try {
      await fenced.post('/api/inkwell/archive/restore', { archive, laterJournal }, fenced.owner, 400)
      assert.equal((await fenced.send(record, undefined, fenced.owner)).status, 404)
    } finally { await fenced.close() }
  } finally { await h.close() }
})
