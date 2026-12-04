import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { createHash } from 'node:crypto'
import { accessToken, autonomousPolicy, canonical, heldPolicy, policyEnvelope, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'
import { emailDigest } from '../src/modules/business-settings/retire.ts'
import { retiredDigest } from '../src/modules/agent-door/retired-refs.ts'
import { harness } from './harness.mjs'

const version = '2026-07-28'
const eventsTool = 'inkwell.events.list'
const eventId = message => message.params._meta['com.runeditrun/eventId']

async function businessFixture() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { issuer: 'https://business.harbour.example', installationId: 'inkwell-test', kid: 'test', privateKey: pair.privateKey }
  const keys = { [signer.kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) }
  const bindings = {
    RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v: 1, issuer: signer.issuer, audience: 'self-host', subject: signer.installationId, keys }),
  }
  const credentials = (app, person) => ({
    origin: app.origin, signer, person, business: 'harbour', consent: 'event-test', agentId: 'agreement-follower',
    surface: { specialist: 'agreement operations', tools: [{ scope: 'agreements:read' }, { scope: 'events:read' }] },
    seq: 0, revision: 0,
  })
  return { bindings, credentials }
}

function mcp(app, token, method, params, signal) {
  const name = params.name ?? params.uri
  return app.mf.dispatchFetch(app.origin + '/mcp', {
    method: 'POST', signal, headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version,
      'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params: {
      ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': version },
    } }),
  })
}

async function subscribe(app, token, uris) {
  const abort = new AbortController()
  const response = await mcp(app, token, 'subscriptions/listen', { notifications: { resourceSubscriptions: uris } }, abort.signal)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/event-stream/)
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  return {
    async next(deadline = performance.now() + 10_000) {
      const timeout = setTimeout(() => abort.abort(), Math.max(0, deadline - performance.now()))
      try {
        while (!buffer.includes('\n\n')) {
          const chunk = await reader.read()
          assert.equal(chunk.done, false, 'subscription closed before the expected event')
          buffer += decoder.decode(chunk.value, { stream: true })
        }
        const end = buffer.indexOf('\n\n')
        const message = JSON.parse(buffer.slice(0, end).split('\n').find(line => line.startsWith('data: ')).slice(6))
        buffer = buffer.slice(end + 2)
        assert.ok(performance.now() < deadline, 'notification arrived within 10 seconds of the app command')
        return message
      } finally { clearTimeout(timeout) }
    },
    async close() { abort.abort(); await reader.cancel().catch(() => {}) },
  }
}

// This journey boots two Workers and restores an archive. Each notification still has its own 10-second deadline.
test('BASE-AGENT-010: agreement changes reach MCP subscribers and replay in order within current native access', { timeout: 120_000 }, async () => {
  const fixture = await businessFixture()
  const app = await harness({ bindings: fixture.bindings })
  let stream
  try {
    const person = { email: 'subscriber@harbour.example', sub: 'business-sender' }
    const member = await app.invite(person.email, 'member')
    const operatorId = (await app.send('/api/inkwell', undefined, member)).value.actor.id
    const owner = (await app.send('/api/inkwell', undefined, app.owner)).value.actor
    await app.command('member.role', { operatorId, role: 'sender' })
    // Bind the test Business identity to the real native member. Record grants below go through the app.
    await app.db.prepare("INSERT INTO bs_team (email,operator_id,invite,state,business_id,business_role) VALUES (?,?,1,'active',?,'member')")
      .bind(person.email, operatorId, person.sub).run()
    // A configured Business: Base admits Business calls only while a settings row says it is not stopped.
    await app.db.prepare('INSERT INTO bs_settings (singleton) VALUES (1)').run()
    const credentials = fixture.credentials(app, person)
    const policy = await policyEnvelope(credentials, autonomousPolicy())
    await app.post('/api/rer/agent-policy', { policy: policy.policy }, '')
    const token = await accessToken(credentials)
    const wrongCompany = await accessToken(credentials, { business: 'another-company' })
    const list = async (args, credential = token) => {
      const response = await mcp(app, credential, 'tools/call', { name: eventsTool, arguments: args })
      assert.equal(response.status, 200)
      const reply = await response.json()
      assert.ok(reply.result?.structuredContent)
      return reply.result.structuredContent
    }
    const read = async uri => (await mcp(app, token, 'resources/read', { uri })).json()
    const denied = await mcp(app, wrongCompany, 'tools/call', { name: eventsTool, arguments: {} })
    assert.equal(denied.status, 401)
    await denied.body.cancel()
    const deniedStream = await mcp(app, wrongCompany, 'subscriptions/listen', { notifications: {} })
    assert.equal(deniedStream.status, 401)
    await deniedStream.body.cancel()

    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const prepare = async title => (await app.command('envelope.prepare', {
      title, filename: 'private-agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
      signers: [{ name: 'Private Recipient', email: 'private-recipient@client.example' }],
      fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .7, width: .4, height: .07 }],
    })).result.id
    const first = await prepare('Private first agreement'), second = await prepare('Private second agreement')
    const uris = [first, second].map(id => 'inkwell://agreement/' + id)
    assert.deepEqual(await list({}), { events: [], cursor: null })
    for (const id of [first, second]) await app.command('envelope.share', { id, email: person.email, access: 'view' })
    const baseline = await list({})
    assert.deepEqual(baseline.events.map(event => event.type), ['agreement.created', 'agreement.created', 'agreement.updated', 'agreement.updated'])
    assert.deepEqual(await list({}, await accessToken(credentials, { scope: 'events:read' })), { events: [], cursor: null })
    const readOnly = await subscribe(app, await accessToken(credentials, { scope: 'agreements:read' }), uris)
    try { assert.deepEqual((await readOnly.next()).params.notifications, {}) } finally { await readOnly.close() }

    stream = await subscribe(app, token, uris)
    const ack = await stream.next()
    assert.equal(ack.method, 'notifications/subscriptions/acknowledged')
    assert.deepEqual(ack.params.notifications.resourceSubscriptions, uris)
    const approval = crypto.randomUUID()
    const notifications = []
    for (const [index, id] of [first, second].entries()) {
      const deadline = performance.now() + 10_000
      await app.command('envelope.approve', { id, eligible: true }, app.owner, 200, index === 0 ? approval : crypto.randomUUID())
      const message = await stream.next(deadline)
      assert.equal(message.method, 'notifications/resources/updated')
      assert.equal(message.params.uri, uris[index])
      assert.equal(typeof eventId(message), 'string')
      notifications.push(eventId(message))
      if (index === 0) await app.command('envelope.approve', { id, eligible: true }, app.owner, 200, approval)
    }
    const replay = await list({ after: baseline.cursor })
    assert.deepEqual(replay.events.map(event => event.id), notifications)
    assert.deepEqual((await list({ after: baseline.cursor, limit: 1 })).events, replay.events.slice(0, 1))
    assert.deepEqual((await list({ after: notifications[0] })).events, replay.events.slice(1))
    assert.equal(replay.cursor, notifications[1])
    assert.deepEqual(await list({ after: baseline.cursor }), replay)
    assert.deepEqual(replay.events, notifications.map((id, index) => ({
      id, uri: uris[index], type: 'agreement.status_changed', version: 3, status: 'awaiting_signature', previousStatus: 'prepared',
      actor: { kind: 'person', person: { id: owner.id, name: owner.name } }, at: replay.events[index].at,
    })))
    assert.ok(replay.events.every(event => Number.isFinite(Date.parse(event.at))))
    const detail = await read(uris[0])
    assert.deepEqual(JSON.parse(detail.result.contents[0].text), { id: first, version: 3, status: 'awaiting_signature' })

    await app.command('envelope.unshare', { id: first, operatorId })
    assert.equal((await app.send('/api/inkwell/envelopes/' + first, undefined, member)).status, 403)
    const unavailable = (await read(uris[0])).error
    assert.equal(unavailable.data.code, 'resource_unavailable')
    assert.deepEqual(unavailable, (await read('inkwell://agreement/' + crypto.randomUUID())).error)
    await app.command('envelope.void', { id: first, reason: 'Private cancellation reason' })
    const deadline = performance.now() + 10_000
    await app.command('envelope.void', { id: second, reason: 'Private cancellation reason' })
    const visible = await stream.next(deadline)
    assert.equal(visible.method, 'notifications/resources/updated')
    assert.equal(visible.params.uri, uris[1], 'the live stream skips the revoked agreement and stays open')
    const filtered = await list({ after: baseline.cursor })
    assert.deepEqual(filtered.events.map(event => event.id), [notifications[1], eventId(visible)])
    assert.equal(filtered.events[1].status, 'voided')
    assert.ok((await list({})).events.every(event => event.uri !== uris[0]), 'revocation hides prior history too')

    await app.post('/api/inkwell/erase', { id: first, confirmation: 'ERASE' })
    assert.deepEqual(await list({ after: notifications[0] }), filtered, 'an erased event remains usable as an opaque cursor')

    const retired = { id: 'retired-colleague', email: 'retired@harbour.example', name: 'Former Colleague', role: 'member', invite: 1 }
    const retirementId = crypto.randomUUID()
    const digest = await emailDigest(retired.email)
    const refDigest = await retiredDigest('person:' + retired.id)
    await app.db.batch([
      app.db.prepare('INSERT INTO bs_retired(digest,invite,erasure_id) VALUES(?,?,?)').bind(digest, retired.invite, retirementId),
      app.db.prepare('INSERT INTO agent_door_retired_refs(digest,marker) VALUES(?,?)').bind(refDigest, 'person:erased:' + retirementId),
    ])
    const archive = (await app.send('/api/inkwell/archive', undefined, app.owner)).value
    assert.ok(!archive.ndjson.includes(eventId(visible)), 'the feed cursor stays with the source installation')
    const restored = await harness({ bindings: fixture.bindings })
    try {
      await restored.post('/api/inkwell/archive/restore', { archive })
      const restoredCredentials = fixture.credentials(restored, { email: owner.email, sub: 'business-owner' })
      assert.equal(await restored.db.prepare('SELECT marker FROM agent_door_retired_refs WHERE digest=?').bind(refDigest).first('marker'), 'person:erased:' + retirementId)
      const now = Math.floor(Date.now() / 1000)
      const roster = await signJws(restoredCredentials.signer.privateKey, restoredCredentials.signer.kid, 'rer-business-settings+jwt', {
        v: 1, iss: restoredCredentials.signer.issuer, aud: 'self-host', sub: restoredCredentials.signer.installationId,
        business: restoredCredentials.business, owner_id: restoredCredentials.person.sub, email: owner.email,
        jti: crypto.randomUUID(), iat: now, exp: now + 300, rev: 1, values: {}, logo: null, team: [retired],
      })
      const mailBefore = restored.sent()
      const { value: settings } = await restored.post('/api/rer/business-settings', { settings: roster }, '')
      assert.deepEqual(settings.retired, [retired.email], 'restored roster retirement blocks the previous invitation')
      assert.equal(await restored.db.prepare('SELECT 1 FROM bs_team WHERE email=?').bind(retired.email).first(), null)
      assert.equal(restored.sent(), mailBefore)

      await restored.post('/api/rer/agent-policy', { policy: (await policyEnvelope(restoredCredentials, autonomousPolicy())).policy }, '')
      const restoredToken = await accessToken(restoredCredentials)
      const replay = async args => (await (await mcp(restored, restoredToken, 'tools/call', { name: eventsTool, arguments: args })).json()).result
      const stale = await replay({ after: eventId(visible) })
      assert.equal(stale._meta['com.runeditrun/error'].code, 'event_cursor_unavailable')
      assert.equal(JSON.parse((await (await mcp(restored, restoredToken, 'resources/read', { uri: uris[1] })).json()).result.contents[0].text).status, 'voided')
      const newBaseline = (await replay({})).structuredContent
      assert.deepEqual(newBaseline.events.map(event => event.type), ['policy.adopted'])
      await restored.command('envelope.hold', { id: second, reason: 'Retain after restore' })
      const newReplay = (await replay({ after: newBaseline.cursor })).structuredContent
      assert.deepEqual(newReplay.events.map(event => [event.uri, event.type]), [[uris[1], 'agreement.updated']])
    } finally { await restored.close() }
  } finally {
    await stream?.close()
    await app.close()
  }
})

test('BASE-AGENT-010: company policy events stay within the Business that adopted them', async () => {
  const fixture = await businessFixture()
  const app = await harness({ bindings: fixture.bindings })
  try {
    const person = { email: 'owner@harbour.example', sub: 'business-owner' }
    await app.db.prepare('INSERT INTO bs_settings (singleton,owner_id) VALUES (1,?)').bind(person.sub).run()
    const credentials = fixture.credentials(app, person)
    const list = async (credential, args = {}) => {
      const response = await mcp(app, await accessToken(credential), 'tools/call', { name: eventsTool, arguments: args })
      assert.equal(response.status, 200)
      return (await response.json()).result.structuredContent
    }
    const adopt = policy => app.post('/api/rer/agent-policy', { policy }, '')
    const first = await policyEnvelope(credentials, autonomousPolicy())
    await adopt(first.policy)
    const original = await list(credentials)
    assert.deepEqual(original.events.map(event => [event.type, event.seq]), [['policy.adopted', 1]])
    assert.equal(original.events[0].decision.document_sha256, createHash('sha256').update(canonical(first.payload.document)).digest('hex'))
    const { signer } = credentials
    await adopt(await signJws(signer.privateKey, signer.kid, 'rer-agent-policy+jwt', { ...first.payload, iat: first.payload.iat + 1, exp: first.payload.exp + 1 }))
    assert.deepEqual(await list(credentials), original, 'renewing freshness creates no additional event')

    const successor = { ...credentials, business: 'new-company', seq: 1, revision: 1 }
    await adopt((await policyEnvelope(successor, autonomousPolicy())).policy)
    const other = await list(successor)
    assert.deepEqual(other.events.map(event => [event.type, event.seq]), [['policy.adopted', 2]])
    assert.deepEqual(await list(successor, { after: original.cursor }), other)
    const obsolete = await mcp(app, await accessToken(credentials), 'tools/call', { name: eventsTool, arguments: {} })
    assert.equal(obsolete.status, 401)
    await obsolete.body.cancel()
  } finally { await app.close() }
})

test('a preparation-only client keeps its scope and human approval under the event-enabled door', async () => {
  const fixture = await businessFixture()
  const app = await harness({ bindings: fixture.bindings })
  try {
    const person = { email: 'owner@harbour.example', sub: 'business-owner' }
    await app.db.prepare('INSERT INTO bs_settings (singleton,owner_id) VALUES (1,?)').bind(person.sub).run()
    const credentials = fixture.credentials(app, person)
    const { result: local } = await app.command('agent.issue')
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const input = {
      title: 'Prepared by a local agent', filename: 'agreement.pdf', pdfBase64: Buffer.from(await pdf.save()).toString('base64'),
      signers: [{ name: 'Client', email: 'client@example.test' }],
      fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .7, width: .4, height: .07 }],
      idempotency_key: crypto.randomUUID(),
    }
    const name = 'inkwell.drafts.prepare.prep_001'
    const call = async (args, requestState) => (await (await mcp(app, local.token, 'tools/call', { name, arguments: args, requestState })).json()).result
    const adopt = async (document, options) => app.post('/api/rer/agent-policy', { policy: (await policyEnvelope(credentials, document, options)).policy }, '')
    const effects = async () => (await app.send('/api/inkwell/envelopes', undefined, app.owner)).value.envelopes
    await adopt(autonomousPolicy())
    const completed = await call(input)
    const decision = 'com.runeditrun/decision'
    assert.deepEqual(completed._meta[decision].classes.map(({ class: cls, facts }) => ({ class: cls, facts })), [
      { class: 'standard', facts: { measure: 1 } }, { class: 'sensitive', facts: { measure: 1, kind: 'agreement' } },
    ])
    const injected = await call({ ...input, internal: true, classes: ['standard'], confirmExternal: true })
    assert.deepEqual(injected._meta[decision].classes, completed._meta[decision].classes)
    assert.deepEqual(injected.structuredContent, completed.structuredContent)
    assert.equal((await effects()).length, 1)

    await adopt(heldPolicy(), { seq: 2, revision: 2 })
    const heldInput = { ...input, idempotency_key: crypto.randomUUID() }
    const pending = await call(heldInput)
    assert.equal(pending.resultType, 'input_required')
    assert.equal(pending._meta[decision].disposition, 'approval')
    assert.equal((await effects()).length, 1, 'the preparation has no effect before approval')
    const path = '/agents/api/approvals/' + pending._meta['com.runeditrun/approval'].id
    const { value: { approval } } = await app.send(path, undefined, app.owner)
    await app.post(path + '/approve', { revision: approval.revision, summary_sha256: approval.summary_sha256 })
    const released = await call(heldInput, pending.requestState)
    assert.ok(released.structuredContent.id)
    assert.equal(released.content.some(item => item.type === 'resource_link'), false)
    const drafts = await effects()
    assert.equal(drafts.length, 2)
    assert.equal(drafts.find(draft => draft.id === released.structuredContent.id)?.status, 'prepared')
    const denied = await mcp(app, local.token, 'tools/call', { name: eventsTool, arguments: {} })
    assert.equal(denied.status, 403)
    await denied.body.cancel()
  } finally { await app.close() }
})
