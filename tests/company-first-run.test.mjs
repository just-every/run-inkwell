import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import { createServer, DevEnvironment, loadConfigFromFile } from 'vite'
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
    assert.deepEqual(audit.value.entries.find(entry => entry.action === 'contacts.seeded').after, {
      count: 1, supplied: 3, alreadyPresent: 1, missingEmail: 1,
    })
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


test('Vite serves company content only to the Worker environment', async () => {
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' })
  const vite = await createServer({
    configFile: false, logLevel: 'silent', optimizeDeps: { noDiscovery: true, include: [] },
    plugins: config.plugins.filter(plugin => plugin?.name === 'inkwell-first-run-content'),
    environments: { ssr: { dev: { createEnvironment: (name, config) => new DevEnvironment(name, config, {}) } } },
    server: { fs: config.server.fs, host: '127.0.0.1', port: 0, ws: false },
  })
  try {
    await vite.listen()
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
    const module = await vite.environments.ssr.transformRequest('/src/first-run.json')
    assert.match(module.code, /\bpeople\b/)
    for (const path of ['/src/first-run.json', '/src/first-run.json?import', '/src/first-run.json?raw']) {
      const response = await fetch(origin + path)
      assert.equal(response.status, 403, path)
      await response.body.cancel()
    }
  } finally {
    await vite.close()
  }
})

const company = {
  name: 'Studio', email: 'agreements@studio.example',
  people: [{ name: 'Private contact', email: 'private@studio.example' }],
}

test('the public signing page and staff entry respect native owner claim and session checks', async () => {
  const unclaimed = await harness({ companyFirstRun: company, claimOwner: false })
  try {
    await applyFirstRun({ DB: unclaimed.db }, company)
    const home = await unclaimed.send('/')
    assert.equal(home.headers.get('x-rer-document'), 'lobby')
    assert.ok(!home.value.includes(company.email))
  } finally {
    await unclaimed.close()
  }

  const claimed = await harness({ companyFirstRun: company })
  try {
    await applyFirstRun({ DB: claimed.db }, company)
    const home = await claimed.send('/')
    assert.equal(home.status, 200)
    assert.equal(home.headers.get('x-rer-document'), 'signing-portal')
    assert.ok(home.value.includes(`href="mailto:${company.email}"`))
    assert.ok(home.value.includes('href="/verify"'))
    assert.ok(home.value.includes('href="/signin?returnTo=%2Fapp"'))
    assert.ok(!home.value.includes(company.people[0].email))
    assert.equal((await claimed.send('/app')).headers.get('location'), '/signin')
    assert.equal((await claimed.send('/setup', undefined, claimed.owner)).headers.get('location'), '/app')
    const viewer = await claimed.invite('viewer@studio.example', 'member')
    assert.equal((await claimed.send('/api/inkwell/contacts', undefined, viewer)).status, 403)
    const foreign = await claimed.mf.dispatchFetch('http://another.example/')
    assert.equal(foreign.status, 404)
    assert.ok(!(await foreign.text()).includes(company.email))
  } finally {
    await claimed.close()
  }
})

test('demo mode ignores a company signing profile already in its database', async () => {
  const demo = await harness({ companyFirstRun: company, bindings: { RER_DEMO: '1' } })
  try {
    await applyFirstRun({ DB: demo.db }, company)
    const home = await demo.send('/')
    assert.equal(home.headers.get('x-rer-document'), 'lobby')
    assert.ok(!home.value.includes(company.email))
    assert.equal((await demo.send('/app', undefined, demo.owner)).headers.get('location'), '/setup')
  } finally {
    await demo.close()
  }
})
