import { readFile, stat } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { performance } from 'node:perf_hooks'

try {
 const { values } = parseArgs({ options: {
  base: { type: 'string' }, 'cookie-file': { type: 'string' }, export: { type: 'string' }, apply: { type: 'string' },
 } })
 if (!values.base || !values['cookie-file'] || !values.export) {
  throw new Error('Usage: node scripts/import-docusign.mjs --base URL --cookie-file PATH --export PATH [--apply FINGERPRINT]')
 }
 const origin = new URL(values.base).origin
 if (!origin.startsWith('https://') && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname)) {
  throw new Error('Use HTTPS or a loopback installation.')
 }
 if ((await stat(values['cookie-file'])).mode & 0o077) throw new Error('The owner session file must be private (mode 0600).')
 if ((await stat(values.export)).size > 8 * 1024 * 1024) throw new Error('The upload exceeds the 8 MiB limit.')
 const cookie = (await readFile(values['cookie-file'], 'utf8')).trim()
 if (!cookie || /[\r\n]/.test(cookie)) throw new Error('Supply the owner Cookie header value on one line.')
 const action = values.apply ? 'apply' : 'preview'
 const started = performance.now()
 console.error(`Docusign ${action} started`)
 const response = await fetch(`${origin}/api/inkwell/docusign-import/${action}`, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
  headers: { origin, cookie, 'content-type': 'application/json', ...(values.apply ? { 'X-Import-Fingerprint': values.apply } : {}) },
  body: await readFile(values.export),
 })
 if (!response.ok) {
  const error = (await response.json().catch(() => ({}))).error
  throw new Error(`Docusign ${action} returned HTTP ${response.status}${error ? '. ' + error : ''}`)
 }
 const receipt = await response.json()
 console.log(JSON.stringify({ ...receipt, elapsedMs: Math.round(performance.now() - started) }, null, 2))
} catch (error) {
 console.error(error.message)
 process.exitCode = 1
}
