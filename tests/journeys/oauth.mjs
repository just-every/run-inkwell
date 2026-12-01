// API-001: exercise native browser form submission and a real local OAuth callback on the emitted Worker.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { startInkwell } from './worker.mjs'

const app = await startInkwell()
let callbackRequest
const receiver = createServer((request, response) => {
  if (request.url.startsWith('/callback?')) callbackRequest = request
  response.setHeader('Content-Type', 'text/plain')
  response.end('App connected')
})
try {
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  const callback = `http://127.0.0.1:${receiver.address().port}/callback`

  const browser = await app.browser.newContext({ viewport: { width: 390, height: 844 } })
  await browser.addCookies([app.ownerCookie()])
  const page = await browser.newPage()
  await page.goto(app.origin + '/app')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('link', { name: 'Connected apps' }).click()
  await page.getByRole('heading', { name: 'Connected apps' }).waitFor()
  await page.getByLabel('App name').fill('Harbour Desk')
  await page.getByLabel('Callback URL').fill(callback)
  await page.getByLabel('Read and list envelopes').check()
  await page.getByRole('button', { name: 'Register app' }).click()
  await page.getByRole('heading', { name: 'Harbour Desk' }).waitFor()
  const clientId = await page.locator('code').textContent()

  const spec = await (await fetch(app.origin + '/api/v1/openapi.json')).json()
  const flow = spec.components.securitySchemes.OAuth.flows.authorizationCode
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(24).toString('base64url')
  const authorization = new URL(flow.authorizationUrl, app.origin)
  authorization.search = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: callback, scope: 'envelopes:read', state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  await page.goto(authorization.href)
  await page.getByRole('heading', { name: 'Connect an app' }).waitFor()
  await page.getByText('Read and list envelopes', { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByRole('button', { name: 'Allow access' }).click()
  await page.getByText('App connected', { exact: true }).waitFor()
  assert.ok(callbackRequest)
  assert.equal(callbackRequest.headers.referer, undefined)
  const returned = new URL(callbackRequest.url, callback)
  assert.ok(returned.searchParams.get('state') === state && returned.searchParams.has('code'))

  const exchange = await fetch(new URL(flow.tokenUrl, app.origin), {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
      code: returned.searchParams.get('code'), code_verifier: verifier,
    }),
  })
  assert.equal(exchange.status, 200)
  const tokens = await exchange.json()
  const list = () => fetch(app.origin + '/api/v1/envelopes', { headers: { authorization: `Bearer ${tokens.access_token}` } })
  assert.equal((await list()).status, 200)

  await page.goto(app.origin + '/api/inkwell/oauth/apps')
  await page.getByRole('button', { name: 'Disconnect Harbour Desk', exact: true }).click()
  await page.getByText('You have no active connections.').waitFor()
  assert.equal((await list()).status, 401)
  console.log('API-001 browser journey passed: registered, authorized and disconnected a loopback OAuth client at 390 pixels.')
} finally {
  receiver.close()
  await app.close()
}
