import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { reserveWorkerPort } from './worker-port.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { port, origin, release } = await reserveWorkerPort()
// The installed homepage reads the claim state from D1: run the emitted Worker
// on its own migrated store, never the checkout's local data.
const persist = await mkdtemp(join(tmpdir(), 'foundation-runtime-'))
let worker
try {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'foundation', '--local', '--persist-to', persist, '--config', 'dist/server/wrangler.json'], { stdio: 'inherit', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--inspector-port', '0', '--local', '--persist-to', persist, '--ip', '127.0.0.1', '--config', 'dist/server/wrangler.json', '--port', String(port), '--var', 'MAIL_PROVIDER:none'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  worker.stdout.on('data', chunk => { output += chunk })
  worker.stderr.on('data', chunk => { output += chunk })
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    try { ready = (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.deepEqual(Object.keys(health.deployment ?? {}).sort(), ['fingerprint', 'sourceSha', 'versionId'])
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  assert.equal(document.headers.get('x-rer-document'), 'lobby', 'an unclaimed installation opens the setup lobby')
  const branding = JSON.parse(await readFile(new URL('../src/branding.json', import.meta.url)))
  const escapedName = branding.name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const lobbyName = escapedName.replaceAll('"', '&quot;').replaceAll("'", '&#39;')
  assert.ok((await document.text()).includes(lobbyName))
  for (const path of ['/missing', '/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  // RECORD-004: the verification page opens signed out.
  const verifyPage = await fetch(`${origin}/verify`, { redirect: 'manual' })
  assert.equal(verifyPage.status, 200)
  const verificationHtml = await verifyPage.text()
  assert.ok(verificationHtml.includes('Check a signed document'))
  const verifyName = escapedName.replaceAll('"', '&quot;').replaceAll("'", '&#x27;')
  assert.ok(verificationHtml.includes(`<title>${verifyName} · Verify a signed document</title>`))
  console.log('HTTP-001 passed against emitted local Worker: health, the installed homepage, HTTP and document 404s')
} finally {
  if (worker) {
    worker.kill('SIGTERM')
    await new Promise(resolve => worker.exitCode !== null ? resolve() : worker.once('exit', resolve))
  }
  await release()
  await rm(persist, { recursive: true, force: true })
  // wrangler dev keeps its scratch (.wrangler/tmp) beside the config it runs, which here is the emitted Worker; the artifact producer refuses that folder in dist/server, so leave the build output as rer build wrote it.
  await rm('dist/server/.wrangler', { recursive: true, force: true })
}
