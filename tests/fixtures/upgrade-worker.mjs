import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { startInkwell } from '../journeys/worker.mjs'

const [label, previous] = process.argv.slice(2)
const { archive, id, original } = JSON.parse(gunzipSync(await readFile('tests/fixtures/' + label + '.json.gz')))
const app = await startInkwell(previous)
try {
  const headers = { cookie: app.owner, origin: app.origin, 'content-type': 'application/json' }
  const get = path => fetch(app.origin + path, { headers, redirect: 'manual' })
  const reply = await fetch(app.origin + '/api/inkwell/archive/restore', {
    method: 'POST', headers, redirect: 'manual', body: JSON.stringify({archive})
  })
  const { error } = await reply.json()
  console.log('Upgraded native Worker', label, reply.status, error?.match(/schema_mismatch[:\w.]+/g))
  assert.equal((await get('/auth/session')).status, 200)
  if (label === 'hubspot') {
    assert.equal(reply.status,409)
    assert.ok(error.includes('schema_mismatch:legacy_evidence'))
    const empty=await get('/api/inkwell/envelopes')
    assert.equal(empty.status,200)
    assert.deepEqual((await empty.json()).envelopes,[])
    console.log('Empty after refusal, owner active')
  } else {
    assert.equal(reply.status,200)
    const pdf=await get('/api/inkwell/envelopes/'+id+'/artifacts/original')
    assert.equal(pdf.status,200)
    assert.ok(Buffer.from(await pdf.arrayBuffer()).equals(Buffer.from(original,'base64')))
    console.log('Upgraded native PDF identical, owner active')
  }
} finally { await app.close() }
