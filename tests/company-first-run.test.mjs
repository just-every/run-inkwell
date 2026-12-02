import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { harness } from './harness.mjs'

const bundle = await build({
  entryPoints: ['src/inkwell/first-run.ts'], bundle: true, format: 'esm', write: false,
})
const { applyFirstRun } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))

test('company setup adds signing contacts once and preserves owner edits and removals', async () => {
  const h = await harness()
  let destination
  try {
    const initialize = (content, env = { DB: h.db }) =>
      withFirstRun({ fetch: () => new Response(null) }, { content, apply: applyFirstRun })
        .fetch(new Request(h.origin), env)
    const original = { name: 'Existing contact', email: 'existing@studio.example' }
    const initial = { name: 'First signer', email: 'signer@studio.example' }
    await h.post('/api/inkwell/contacts', original)
    const company = {
      name: 'Studio', email: 'agreements@studio.example',
      people: [{ ...original, name: 'Original directory name' }, initial, { name: 'No mailbox' }],
    }
    const mailBefore = h.sent()
    await initialize(company, { DB: h.db, RER_DEMO: '1' })
    assert.equal(await h.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='rer_first_run'").first(), null)
    await Promise.all([initialize(company), initialize(company)])
    assert.equal(await h.db.prepare('SELECT count(*) AS count FROM rer_first_run').first('count'), 1)
    const contacts = async () => (await h.send('/api/inkwell/contacts', undefined, h.owner)).value.contacts
    assert.deepEqual((await contacts()).map(({ name, email }) => ({ name, email })), [original, initial])
    assert.equal((await h.send('/api/inkwell/contacts')).status, 401)
    assert.equal(h.sent(), mailBefore)

    const originalProfile = await h.db.prepare("SELECT value FROM iw_settings WHERE key='signing_portal'").first('value')
    assert.deepEqual(JSON.parse(originalProfile), { email: company.email })
    await h.post('/api/inkwell/contacts/remove', { email: initial.email })
    await initialize({ ...company, email: 'changed@studio.example' })
    assert.deepEqual((await contacts()).map(({ name, email }) => ({ name, email })), [original])
    assert.equal(await h.db.prepare("SELECT value FROM iw_settings WHERE key='signing_portal'").first('value'), originalProfile)
    const audit = await h.send('/api/inkwell/audit?actor=rer%3Acompany-setup', undefined, h.owner)
    assert.deepEqual(audit.value.entries.map(entry => entry.action).sort(), ['contacts.seeded', 'setting.created'])
    assert.equal(audit.value.entries.find(entry => entry.action === 'contacts.seeded').after.count, 1)
    const exported = await h.send('/api/inkwell/archive', undefined, h.owner)
    assert.equal(exported.status, 200)
    const archive = exported.value
    const manifest = JSON.parse(archive.ndjson.split('\n')[0])
    assert.ok(!manifest.tables.some(table => table.name === 'rer_first_run'))
    destination = await harness()
    await destination.post('/api/inkwell/archive/restore', { archive })
  } finally {
    await destination?.close()
    await h.close()
  }
})
