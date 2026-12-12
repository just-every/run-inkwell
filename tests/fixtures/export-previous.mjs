// Run from an isolated, frozen install of the historical source after its own
// production build. Its journey helper applies native Wrangler migrations.
import { startInkwell } from './tests/journeys/worker.mjs'
import { PDFDocument } from 'pdf-lib'
import { writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const app = await startInkwell()
try {
  const pdf = await PDFDocument.create()
  pdf.addPage([595,842]).drawText('Harbour Studio agreement for review')
  const bytes = Buffer.from(await pdf.save())
  const { id } = await app.command('envelope.prepare', {
    title: 'Agreement from the previous release', filename: 'agreement.pdf', pdfBase64: bytes.toString('base64'),
    signers: [{ name: 'Harbour Owner', email: 'owner@harbour.example' }],
    fields: [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .07 }],
  })
  const get = async path => {
    const response = await fetch(app.origin + path, { headers: { cookie: app.owner }, redirect: 'manual' })
    assert.equal(response.status, 200, path)
    return response
  }
  const original = await get('/api/inkwell/envelopes/' + id + '/artifacts/original')
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes)
  const archive = await (await get('/api/inkwell/archive')).json()
  const manifest = JSON.parse(archive.ndjson.split('\n', 1)[0])
  assert.ok(manifest.migrations.length)
  assert.ok(!archive.ndjson.includes(app.owner))
  console.log('Historical Worker', manifest.migrations.length, manifest.migrations.at(-1), manifest.schema,
    createHash('sha256').update(archive.ndjson).digest('hex'))
  await writeFile(process.argv[2], gzipSync(JSON.stringify({ id, original: bytes.toString('base64'), archive })))
} finally { await app.close() }
