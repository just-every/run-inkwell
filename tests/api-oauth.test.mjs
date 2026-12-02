import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { harness, testVariants } from './harness.mjs'

const apps = '/api/inkwell/oauth/apps'
const callback = 'http://127.0.0.1:31984/callback?from=inkwell&label=partner%20app&rule=rate%25'
const digest = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding)
const bearer = token => ({ authorization: `Bearer ${token}` })

async function form(h, path, values, cookie = '', headers = {}) {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(key, item)
  }
  const response = await h.mf.dispatchFetch(h.origin + path, {
    method: 'POST', body, redirect: 'manual', headers: { origin: h.origin, cookie, ...headers },
  })
  const value = (response.headers.get('content-type') ?? '').includes('application/json') ? await response.json() : await response.text()
  return { status: response.status, headers: response.headers, value }
}

async function register(h, scopes, name = 'Harbour Desk') {
  const saved = await form(h, apps, { action: 'register', name, redirect_uri: callback, scope: scopes }, h.owner)
  assert.equal(saved.status, 303)
  const management = await h.send(apps, undefined, h.owner)
  assert.equal(management.status, 200)
  return management.value.match(new RegExp(`<h3>${name}</h3>\\s*<dl><dt>Client ID</dt><dd><code>([^<]+)`))[1]
}

function authorize(path, clientId, scope) {
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(24).toString('base64url')
  const params = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: callback,
    code_challenge: digest(verifier, 'base64url'), code_challenge_method: 'S256', scope, state,
  })
  return { path, verifier, state, params, url: path + '?' + params }
}

function consentInput(page, decision = 'allow') {
  assert.equal(page.status, 200)
  assert.match(page.value, /<form action="[^"]+" method="post">/)
  return { consent: page.value.match(/name="consent" value="([^"]+)"/)[1], decision }
}

async function permit(h, request, cookie = h.owner) {
  const page = await h.send(request.url, undefined, cookie)
  const consent = await form(h, request.path, consentInput(page), cookie)
  assert.equal(consent.status, 303)
  const redirect = consent.headers.get('location')
  assert.ok(redirect.startsWith(callback + '&'), 'the registered callback query is preserved verbatim')
  const location = new URL(redirect)
  assert.equal(location.origin + location.pathname, new URL(callback).origin + new URL(callback).pathname)
  assert.equal(location.searchParams.get('state'), request.state)
  assert.equal(location.searchParams.get('from'), 'inkwell')
  assert.ok(location.searchParams.has('code'))
  return {
    grant_type: 'authorization_code', client_id: request.params.get('client_id'),
    code: location.searchParams.get('code'), redirect_uri: callback, code_verifier: request.verifier,
  }
}

async function draft(title = 'Partner agreement') {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792]).drawText(title)
  return {
    title, filename: 'agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
    signers: [{ name: 'Mara Quinn', email: 'mara@supplier.example' }],
    fields: [{ id: 'sig', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .5, width: .4, height: .05 }],
    commandId: randomUUID(),
  }
}

const refreshInput = (client_id, refresh_token) => ({ client_id, refresh_token, grant_type: 'refresh_token' })
const api = async (h, token, path = '/api/v1/envelopes', body) => h.send(path, body, '', bearer(token))

const oauthFlows = testVariants(test, 'API-001: OAuth consent, credential lifecycle and sending')
oauthFlows('API-001: an OpenAPI client obtains member consent, uses PKCE once, prepares only drafts and loses access when disconnected', async () => {
  const h = await harness()
  try {
    const openapi = (await h.send('/api/v1/openapi.json')).value
    const flow = openapi.components.securitySchemes.OAuth.flows.authorizationCode
    const create = Object.entries(openapi.paths).find(([, methods]) => methods.post?.operationId === 'prepareEnvelope')[0]
    assert.ok(openapi.paths[create].post.security.some(credential => credential.OAuth?.includes('envelopes:prepare')))
    const client = await register(h, ['envelopes:prepare'])
    const otherClient = await register(h, ['envelopes:prepare'], 'Another Client')
    const admin = await h.invite('oauth-admin@harbour.example', 'admin')
    const request = authorize(flow.authorizationUrl, client, 'envelopes:prepare')
    const anonymous = await h.send(request.url)
    assert.equal(anonymous.status, 303)
    const signIn = new URL(anonymous.headers.get('location'), h.origin)
    assert.equal(signIn.pathname, '/signin')
    const signInPage = await h.send(signIn.pathname + signIn.search)
    const returnTo = signInPage.value.match(/name="returnTo" value="([^"]+)"/)[1].replaceAll('&amp;', '&')
    const email = 'owner@harbour.example'
    assert.equal((await form(h, '/auth/magic-link', { email, returnTo })).status, 303)
    const message = await h.mail(email)
    const link = new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
    const signedIn = await h.send('/auth/confirm', { token: link.searchParams.get('token') })
    assert.equal(signedIn.status, 303)
    assert.equal(new URL(signedIn.headers.get('location'), h.origin).pathname, flow.authorizationUrl)
    const loginConsent = await h.send(signedIn.headers.get('location'), undefined, signedIn.cookie)
    assert.equal(loginConsent.status, 200)
    assert.match(loginConsent.value, /Connect an app/)

    for (const replacement of [
      { redirect_uri: 'https://unregistered.example/callback' },
      { redirect_uri: callback.replace('31984', '31985') },
      { code_challenge_method: 'plain' },
      { scope: 'envelopes:send' },
    ]) {
      const params = new URLSearchParams(request.params)
      for (const [key, value] of Object.entries(replacement)) params.set(key, value)
      const refused = await h.send(request.path + '?' + params, undefined, h.owner)
      assert.equal(refused.status, 400)
      assert.equal(refused.headers.get('location'), null)
    }

    const page = await h.send(request.url, undefined, h.owner)
    assert.match(page.value, /Connect an app/)
    assert.match(page.value, /Harbour Desk/)
    assert.match(page.value, /Create unsigned drafts/)
    assert.doesNotMatch(page.value, /Send envelopes under/)
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(page.headers.get('referrer-policy'), 'same-origin')
    const decision = consentInput(page, 'deny')
    assert.equal((await form(h, request.path, decision, h.owner, { origin: 'https://elsewhere.example' })).status, 403)
    assert.equal((await form(h, request.path, decision, admin)).status, 409)
    const denied = await form(h, request.path, decision, h.owner)
    const denial = new URL(denied.headers.get('location'))
    assert.equal(denial.searchParams.get('error'), 'access_denied')
    assert.equal(denial.searchParams.get('state'), request.state)
    assert.equal(denial.searchParams.has('code'), false)
    assert.equal((await form(h, request.path, { ...decision, decision: 'allow' }, h.owner)).status, 409)

    const code = await permit(h, authorize(flow.authorizationUrl, client, 'envelopes:prepare'))
    const savedCode = await h.db.prepare('SELECT code_hash FROM iw_oauth_authorizations WHERE code_hash=?').bind(digest(code.code)).first()
    assert.ok(savedCode?.code_hash === digest(code.code))
    for (const invalid of [
      { code_verifier: randomBytes(32).toString('base64url') },
      { client_id: otherClient },
      { redirect_uri: callback + '&changed=1' },
    ]) {
      const response = await form(h, flow.tokenUrl, { ...code, ...invalid })
      assert.equal(response.status, 400)
      assert.equal(response.value.error, 'invalid_grant')
    }

    const exchanges = await Promise.all([form(h, flow.tokenUrl, code), form(h, flow.tokenUrl, code)])
    assert.deepEqual(exchanges.map(exchange => exchange.status).sort(), [200, 400])
    assert.equal(exchanges.find(exchange => exchange.status === 400).value.error, 'invalid_grant')
    const issued = exchanges.find(exchange => exchange.status === 200)
    assert.equal(issued.headers.get('cache-control'), 'no-store')
    assert.equal(issued.value.expires_in, 3600)
    assert.equal(issued.value.scope, 'envelopes:prepare')
    const { access_token: token, refresh_token: refresh } = issued.value
    const custody = await h.db.prepare('SELECT access_hash,refresh_hash FROM iw_oauth_tokens').first()
    assert.ok(custody.access_hash === digest(token) && custody.refresh_hash === digest(refresh), 'credential storage holds only the hashes')

    const body = await draft(), mailBefore = h.sent()
    const prepared = await api(h, token, create, body)
    assert.equal(prepared.status, 200)
    assert.equal((await api(h, token, create, body)).value.result.id, prepared.value.result.id)
    const record = (await h.send('/api/inkwell/envelopes/' + prepared.value.result.id, undefined, h.owner)).value.envelope
    const owner = (await h.send('/api/inkwell', undefined, h.owner)).value.actor
    assert.equal(record.createdBy, owner.id)
    assert.equal(record.status, 'prepared')
    assert.equal((await api(h, token, create, { ...body, commandId: randomUUID(), status: 'sent' })).status, 403)
    assert.equal(h.sent(), mailBefore)
    assert.equal((await api(h, token)).status, 403)
    assert.equal((await api(h, refresh, create, body)).status, 401)
    assert.equal((await h.send(apps, undefined, h.owner, bearer(token))).status, 403)

    const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value.ndjson
    const manifest = JSON.parse(archive.split('\n')[0])
    assert.equal(manifest.tables.some(table => table.name.startsWith('iw_oauth_')), false)
    assert.ok(!archive.includes(custody.refresh_hash) && !archive.includes(custody.access_hash))
    const grants = await h.send(apps, undefined, h.owner)
    const grantId = grants.value.match(/name="id" value="([^"]+)"><button type="submit" name="action" value="disconnect"/)[1]
    assert.equal((await form(h, apps, { action: 'disconnect', id: grantId }, admin)).status, 303)
    assert.equal((await api(h, token, create, body)).status, 200, 'another member cannot disconnect the owner’s grant')
    assert.equal((await form(h, apps, { action: 'disconnect', id: grantId }, h.owner)).status, 303)
    assert.equal((await api(h, token, create, body)).status, 401, 'a cached draft receipt must not bypass revocation')
    const revoked = await form(h, flow.tokenUrl, refreshInput(client, refresh))
    assert.equal(revoked.status, 400)
    assert.equal(revoked.value.error, 'invalid_grant')
  } finally { await h.close() }
})

oauthFlows('API-001: rotating refresh preserves scopes and loses authority on replay, expiry, revocation or sender permission loss', async () => {
  const h = await harness()
  try {
    const tokenPath = '/api/oauth/token', authorizePath = '/api/oauth/authorize', revokePath = '/api/oauth/revoke'
    const client = await register(h, ['envelopes:read', 'envelopes:prepare'])
    const issue = async (cookie = h.owner, scope = 'envelopes:read') => {
      const issued = await form(h, tokenPath, await permit(h, authorize(authorizePath, client, scope), cookie))
      assert.equal(issued.status, 200)
      return issued.value
    }
    const initial = await issue()
    assert.equal((await api(h, initial.access_token)).status, 200)
    const extended = await form(h, tokenPath, { ...refreshInput(client, initial.refresh_token), scope: 'envelopes:prepare' })
    assert.equal(extended.value.error, 'invalid_scope')
    const rolled = await form(h, tokenPath, refreshInput(client, initial.refresh_token))
    assert.equal(rolled.status, 200)
    assert.equal(rolled.value.scope, 'envelopes:read')
    assert.ok(rolled.value.refresh_token !== initial.refresh_token)
    assert.equal((await api(h, rolled.value.access_token)).status, 200)
    assert.equal((await form(h, tokenPath, refreshInput(client, initial.refresh_token))).value.error, 'invalid_grant')
    assert.equal((await api(h, rolled.value.access_token)).status, 401)
    assert.equal((await form(h, tokenPath, refreshInput(client, rolled.value.refresh_token))).value.error, 'invalid_grant')

    const expiredCode = await permit(h, authorize(authorizePath, client, 'envelopes:read'))
    await h.db.prepare('UPDATE iw_oauth_authorizations SET expires_at=? WHERE code_hash=?')
      .bind(Date.now() - 1000, digest(expiredCode.code)).run()
    const late = await form(h, tokenPath, expiredCode)
    assert.equal(late.status, 400)
    assert.equal(late.value.error, 'invalid_grant')

    const access = await issue()
    await h.db.prepare('UPDATE iw_oauth_tokens SET access_expires_at=? WHERE access_hash=?')
      .bind(Date.now() - 1000, digest(access.access_token)).run()
    assert.equal((await api(h, access.access_token)).status, 401)
    const renewed = await form(h, tokenPath, refreshInput(client, access.refresh_token))
    assert.equal(renewed.status, 200)
    const revoked = await form(h, revokePath, { client_id: client, token: renewed.value.refresh_token })
    assert.equal(revoked.status, 200)
    assert.equal((await form(h, revokePath, { client_id: client, token: renewed.value.refresh_token })).status, 200)
    assert.equal((await form(h, tokenPath, refreshInput(client, renewed.value.refresh_token))).value.error, 'invalid_grant')

    const sender = await h.invite('oauth-sender@harbour.example', 'member')
    const memberId = (await h.send('/api/inkwell', undefined, sender)).value.actor.id
    await h.command('member.role', { operatorId: memberId, role: 'sender' })
    const senderRequest = authorize(authorizePath, client, 'envelopes:read')
    assert.equal((await h.send(senderRequest.url, undefined, sender)).status, 403)
    const permission = (enabled, expectedVersion) =>
      h.post('/api/inkwell/api-key-permissions', { memberId, enabled, expectedVersion, commandId: randomUUID() })
    await permission(true, 0)
    const senderAccess = await issue(sender)
    const ownerOnly = (await h.command('envelope.prepare', await draft('An unshared envelope'))).result.id
    assert.equal((await api(h, senderAccess.access_token, '/api/v1/envelopes/' + ownerOnly)).status, 403)
    await permission(false, 1)
    await permission(true, 2)
    assert.equal((await api(h, senderAccess.access_token)).status, 401, 'restoring permission cannot revive the earlier grant')
    assert.equal((await form(h, tokenPath, refreshInput(client, senderAccess.refresh_token))).value.error, 'invalid_grant')
    const replacement = await issue(sender)
    const prepareAccess = await issue(sender, 'envelopes:prepare')
    const prepare = async access => api(h, access.access_token, '/api/v1/envelopes', { ...await draft(), commandId: randomUUID() })
    assert.equal((await prepare(prepareAccess)).status, 200)
    const saveProfile = (input = {}) => h.post('/api/inkwell/send-policy-scopes', {
      commandId: randomUUID(), kind: 'profile', name: 'Templates only', members: [memberId], expectedVersion: 0,
      permissions: { templatesOnly: true, bulkSend: false }, ...input,
    })
    const { value: { scope: profile } } = await saveProfile()
    assert.equal((await prepare(prepareAccess)).status, 401)
    assert.equal((await api(h, replacement.access_token)).status, 200)
    const restrictedAccess = await issue(sender, 'envelopes:prepare')
    assert.equal((await prepare(restrictedAccess)).value.code, 'templates_only')
    await saveProfile({ id: profile.id, expectedVersion: profile.version, members: [] })
    assert.equal((await form(h, tokenPath, refreshInput(client, prepareAccess.refresh_token))).value.error, 'invalid_grant')
    assert.equal((await prepare(restrictedAccess)).status, 200)
    assert.equal((await form(h, apps, { action: 'disable', id: client }, h.owner)).status, 303)
    assert.equal((await api(h, replacement.access_token)).status, 401)
  } finally { await h.close() }
})

oauthFlows('API-001 and SEND-001: OAuth sends obey policy, record the app and hold after grant revocation', async () => {
  const h = await harness()
  try {
    const client = await register(h, ['envelopes:read', 'envelopes:send'])
    const code = await permit(h, authorize('/api/oauth/authorize', client, 'envelopes:read envelopes:send'))
    const { value: tokens, status } = await form(h, '/api/oauth/token', code)
    assert.equal(status, 200)
    const envelope = { ...await draft('Scheduled app send'), status: 'sent' }
    const refused = await api(h, tokens.access_token, '/api/v1/envelopes', envelope)
    assert.equal(refused.status, 403)
    assert.equal(refused.value.code, 'send_policy_off')
    assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM iw_envelopes').first()).n, 0)
    await h.command('account.send_policy', { source: 'api', expectedVersion: 0, mode: 'autonomous' })

    const immediate = {
      ...await draft('Agreement sent by an app'), status: 'sent',
      signers: [{ name: 'Dana Ray', email: 'dana@supplier.example' }],
    }
    const released = await api(h, tokens.access_token, '/api/v1/envelopes', immediate)
    assert.equal(released.status, 200)
    const releasedId = released.value.result.id
    const storedEnvelope = async installation => JSON.parse((await installation.db.prepare('SELECT data FROM iw_envelopes WHERE id=?')
      .bind(releasedId).first()).data)
    const original = await storedEnvelope(h)
    assert.equal(original.status, 'awaiting_signature')
    assert.ok(await h.mail('dana@supplier.example', 'Please sign:'))
    assert.equal(original.sendOrigin.credential.clientId, client)

    const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const other = await harness()
    try {
      assert.equal((await api(other, tokens.access_token)).status, 401)
      await other.post('/api/inkwell/archive/restore', { archive })
      assert.deepEqual(await storedEnvelope(other), original, 'every exported envelope field, including OAuth sending evidence, survives restore')
      assert.equal((await api(other, tokens.access_token)).status, 401)
      const refresh = await form(other, '/api/oauth/token', refreshInput(client, tokens.refresh_token))
      assert.equal(refresh.status, 400)
      assert.equal(refresh.value.error, 'invalid_client')
    } finally { await other.close() }

    const sendAt = { at: new Date(Date.now() + 86_400_000).toISOString().slice(0, 16), timeZone: 'Pacific/Honolulu' }
    const sent = await api(h, tokens.access_token, '/api/v1/envelopes', { ...envelope, sendAt })
    assert.equal(sent.status, 200)
    const { id, scheduled } = sent.value.result
    const read = async () => (await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)).value.envelope
    const approved = (await read()).events.findLast(event => event.action === 'envelope.approved')
    assert.equal(approved.detail.sendPolicy.source, 'api')
    assert.equal(approved.detail.sendPolicy.credential.kind, 'oauth_grant')
    assert.equal(approved.detail.sendPolicy.credential.clientId, client)
    await form(h, '/api/oauth/revoke', { client_id: client, token: tokens.refresh_token })
    await h.scheduled(Date.parse(scheduled.at) + 1000)
    const held = await read()
    assert.equal(held.status, 'prepared')
    assert.ok(held.sendHold)
    assert.equal(await h.mail('mara@supplier.example', 'Please sign:'), undefined)
    assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM iw_signers WHERE envelope_id=?').bind(id).first()).n, 0)
  } finally { await h.close() }
})
