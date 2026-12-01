import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'

const settings = '/auth/settings/scim'
const users = '/scim/v2/Users'
const userSchema = 'urn:ietf:params:scim:schemas:core:2.0:User'
const patchSchema = 'urn:ietf:params:scim:api:messages:2.0:PatchOp'
const listSchema = 'urn:ietf:params:scim:api:messages:2.0:ListResponse'
const errorSchema = 'urn:ietf:params:scim:api:messages:2.0:Error'

function identityProvider(h, bearer) {
  async function send(path = users, method = 'GET', body, headers = {}) {
    const response = await h.mf.dispatchFetch(h.origin + path, {
      method,
      headers: {
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/scim+json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
    })
    assert.equal(response.headers.get('content-type'), 'application/scim+json')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const value = await response.json()
    if (response.status >= 400) {
      assert.deepEqual(value.schemas, [errorSchema])
      assert.equal(value.status, String(response.status))
    }
    return { status: response.status, headers: response.headers, value }
  }
  return {
    send,
    create: (userName, attributes = {}) => send(users, 'POST', { schemas: [userSchema], userName, ...attributes }),
    find: (filter, paging = '') => send(users + '?filter=' + encodeURIComponent(filter) + paging),
    patch: (id, ...Operations) => send(users + '/' + id, 'PATCH', { schemas: [patchSchema], Operations }),
    activate: (id, active) => send(users + '/' + id, 'PATCH', {
      schemas: [patchSchema], Operations: [{ op: 'Replace', path: 'active', value: active }],
    }),
  }
}

async function settingForm(h, action, { cookie = h.owner, origin = h.origin } = {}) {
  const response = await h.mf.dispatchFetch(h.origin + settings, {
    method: 'POST',
    headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action }),
    redirect: 'manual',
  })
  return { status: response.status, headers: response.headers, html: await response.text() }
}

const mailToken = async (h, email) => {
  const message = await h.mail(email)
  assert.ok(message, 'the local mail edge received an ordinary auth message')
  return new URL(message.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
}

async function enable(h) {
  const page = await h.send(settings, undefined, h.owner)
  assert.equal(page.status, 200)
  assert.match(page.value, /Provisioning is disabled/)
  assert.ok(page.value.includes(h.origin + '/scim/v2'))
  assert.equal((await settingForm(h, 'rotate')).status, 403, 'bootstrap alone has no fresh email proof')
  const email = (await h.send('/auth/session', undefined, h.owner)).value.operator.email
  await h.post('/auth/step-up', { action: 'credentials:mint', returnTo: settings }, h.owner, 202)
  const confirmed = await h.post('/auth/confirm', { token: await mailToken(h, email) }, h.owner, 303)
  assert.equal(confirmed.headers.get('location'), settings)
  return rotate(h)
}

async function rotate(h) {
  const result = await settingForm(h, 'rotate')
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  const token = /id="scim-token" readonly autocomplete="off" value="([A-Za-z0-9_-]{43})"/.exec(result.html)?.[1]
  assert.ok(token, 'a successful settings change reveals the bearer once')
  assert.ok(!(await h.send(settings, undefined, h.owner)).value.includes(token), 'reading settings never reveals the bearer')
  return token
}

test('ADMIN-003: a local identity provider provisions a native member and deactivation immediately fences their existing session', async () => {
  const h = await harness()
  try {
    assert.equal((await identityProvider(h).send(users, 'GET', undefined, { cookie: h.owner })).status, 401)
    const bearer = await enable(h)
    const provider = identityProvider(h, bearer)
    const email = 'mara.scim@harbour.example'
    const created = await provider.create(email.toUpperCase(), { displayName: 'Mara Quinn', externalId: 'harbour-42' })
    assert.equal(created.status, 201)
    const user = created.value
    assert.deepEqual(user.schemas, [userSchema])
    assert.equal(user.userName, email)
    assert.equal(user.externalId, 'harbour-42')
    assert.equal(user.active, true)
    assert.equal(created.headers.get('location'), h.origin + users + '/' + user.id)
    assert.deepEqual((await provider.send(users + '/' + user.id)).value, user)
    const lookup = await provider.find(`userName eq "${email.toUpperCase()}"`)
    assert.deepEqual(lookup.value, { schemas: [listSchema], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: [user] })
    assert.equal((await provider.find('externalId eq "harbour-42"')).value.Resources[0].id, user.id)
    assert.equal((await provider.find('externalId eq "harbour-42"', '&count=0')).value.Resources.length, 0)

    await h.post('/auth/magic-link', { email, returnTo: '/app' }, '', 202)
    const signedIn = await h.post('/auth/confirm', { token: await mailToken(h, email) }, '', 303)
    const cookie = signedIn.cookie
    assert.ok(cookie, 'native confirmation issued a member cookie')
    const workspace = await h.send('/api/inkwell', undefined, cookie)
    assert.equal(workspace.status, 200)
    assert.equal(workspace.value.actor.id, user.id)
    assert.equal(workspace.value.actor.role, 'viewer')
    await h.post('/auth/magic-link', { email }, '', 202)
    const outstanding = await mailToken(h, email)

    const deactivated = await provider.activate(user.id, false)
    assert.equal(deactivated.status, 200)
    assert.equal(deactivated.value.active, false)
    assert.equal((await provider.activate(user.id, false)).status, 200)
    assert.equal((await h.send('/auth/session', undefined, cookie)).status, 401)
    assert.equal((await h.send('/api/inkwell', undefined, cookie)).status, 401)
    const app = await h.send('/app', undefined, cookie)
    assert.equal(app.status, 303)
    assert.equal(app.headers.get('location'), '/signin')
    const mailCount = h.sent()
    await h.post('/auth/magic-link', { email }, '', 202)
    assert.equal(h.sent(), mailCount, 'an inactive account receives no sign-in link')

    const restored = await provider.patch(user.id, { Op: 'replace', Value: { Active: true } })
    assert.equal(restored.status, 200)
    assert.equal(restored.value.active, true)
    assert.equal((await h.send('/api/inkwell', undefined, cookie)).status, 401, 'reactivation cannot revive a session')
    await h.post('/auth/confirm', { token: outstanding }, '', 400)
    const ownerView = await h.send('/auth/operators', undefined, h.owner)
    assert.ok(ownerView.value.some(person => person.id === user.id && person.role === 'member' && person.status === 'active'))
    const audit = (await h.db.prepare('SELECT action,actor_id FROM iw_account_audit WHERE target=? ORDER BY action').bind('member:' + user.id).all()).results
    assert.deepEqual(audit, ['created', 'deactivated', 'reactivated'].map(action => ({ action: 'member.' + action, actor_id: 'scim' })))
  } finally { await h.close() }
})

test('ADMIN-003: the owner controls one installation credential and SCIM cannot adopt or change unmanaged accounts', async () => {
  const h = await harness()
  try {
    const adminEmail = 'admin.scim@harbour.example'
    const admin = await h.invite(adminEmail, 'admin')
    const member = await h.invite('manual.scim@harbour.example', 'member')
    const ownerId = (await h.send('/auth/session', undefined, h.owner)).value.operator.id
    for (const cookie of ['', admin, member]) {
      assert.equal((await h.send(settings, undefined, cookie)).status, cookie ? 403 : 401)
      assert.equal((await settingForm(h, 'rotate', { cookie })).status, cookie ? 403 : 401)
    }
    const first = await enable(h), provider = identityProvider(h, first)
    assert.equal((await settingForm(h, 'disable', { origin: 'https://elsewhere.example' })).status, 403)
    assert.equal((await h.send(settings, undefined, '', { authorization: 'Bearer ' + first })).status, 403)
    assert.equal((await h.send('/api/inkwell', undefined, h.owner, { authorization: 'Bearer ' + first })).status, 403)
    const nativePeople = (await h.send('/auth/operators', undefined, h.owner)).value
    for (const person of nativePeople) {
      const conflict = await provider.create(person.email)
      assert.equal(conflict.status, 409)
      assert.equal(conflict.value.scimType, 'uniqueness')
      assert.equal((await provider.activate(person.id, false)).status, 404)
    }
    assert.equal((await provider.send()).value.totalResults, 0)
    assert.equal((await provider.find('displayName co "a"')).value.scimType, 'invalidFilter')
    assert.equal((await provider.create('duplicate@harbour.example', { USERNAME: 'different@harbour.example' })).status, 400)

    const request = email => provider.create(email, { externalId: 'one', active: false, roles: [{ value: 'owner' }] })
    const results = await Promise.all([request('one@harbour.example'), request('two@harbour.example')])
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409])
    const provisioned = results.find(result => result.status === 201).value
    assert.equal(provisioned.active, false)
    assert.equal((await provider.send()).value.totalResults, 1)
    assert.equal((await provider.find('externalId eq "one"', '&startIndex=2&count=1')).value.Resources.length, 0)
    const rejected = await provider.patch(provisioned.id,
      { op: 'replace', path: 'active', value: true }, { op: 'replace', path: 'roles', value: 'owner' })
    assert.equal(rejected.status, 400)
    assert.equal((await provider.send(users + '/' + provisioned.id)).value.active, false, 'a bad patch applies none of its operations')
    assert.equal((await h.send('/auth/operators', undefined, h.owner)).value.find(person => person.id === provisioned.id).role, 'member')
    const activated = await provider.patch(provisioned.id, { op: 'replace', path: userSchema + ':Active', value: true })
    assert.equal(activated.status, 200)
    assert.equal(activated.value.active, true)

    const other = await harness()
    try {
      const otherBearer = await enable(other)
      assert.equal((await identityProvider(other, first).send()).status, 401)
      assert.equal((await identityProvider(other, otherBearer).send(users + '/' + provisioned.id)).status, 404)
    } finally { await other.close() }

    const second = await rotate(h), replacement = identityProvider(h, second)
    assert.equal((await provider.activate(provisioned.id, true)).status, 401)
    assert.equal((await replacement.send(users + '/' + provisioned.id)).status, 200)
    const row = await h.db.prepare('SELECT token_hash FROM oa_scim_settings').first()
    assert.ok(row.token_hash !== second && /^[a-f0-9]{64}$/.test(row.token_hash), 'only a digest is stored')
    const archive = await h.send('/api/inkwell/archive', undefined, h.owner)
    assert.equal(archive.status, 200)
    const { ndjson } = archive.value
    const manifest = JSON.parse(ndjson.split('\n', 1)[0])
    for (const table of ['oa_scim_settings', 'oa_scim_users']) {
      assert.ok(manifest.excludedTables.includes(table), 'the archive reports excluded SCIM installation state')
      assert.ok(!manifest.tables.some(entry => entry.name === table), 'the archive contains no SCIM configuration or mapping rows')
    }
    assert.ok(!ndjson.includes(second) && !ndjson.includes(row.token_hash), 'the installation archive excludes the credential')
    assert.equal((await settingForm(h, 'disable')).status, 200)
    assert.equal((await replacement.send()).status, 401)
    assert.equal((await settingForm(h, 'disable')).status, 200)

    const query = '?target=settings%3Ascim'
    const audit = await h.send('/api/inkwell/audit' + query, undefined, admin)
    assert.equal(audit.status, 200)
    for (const event of audit.value.entries) {
      assert.equal(event.actorId, ownerId)
      assert.ok(Number.isFinite(Date.parse(event.at)))
    }
    const changes = Object.fromEntries(audit.value.entries.map(({ action, before, after }) => [action, [before, after]]))
    assert.equal(audit.value.entries.length, 3, 'only actual credential changes are recorded')
    assert.deepEqual(changes, {
      'scim.enabled': [{ enabled: false }, { enabled: true }],
      'scim.rotated': [{ enabled: true }, { enabled: true }],
      'scim.disabled': [{ enabled: true }, { enabled: false }],
    })
    const csv = await h.send('/api/inkwell/audit.csv' + query, undefined, admin)
    assert.equal(csv.status, 200)
    for (const action of Object.keys(changes)) assert.ok(csv.value.includes(action))
    for (const secret of [first, second, row.token_hash]) {
      assert.ok(!JSON.stringify(audit.value).includes(secret) && !csv.value.includes(secret), 'audit omits SCIM credential material')
    }
    assert.equal((await h.send('/api/inkwell', undefined, h.owner)).status, 200, 'the owner recovery path is independent of SCIM')
  } finally { await h.close() }
})
