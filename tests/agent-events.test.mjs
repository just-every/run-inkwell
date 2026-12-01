import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { accessToken, autonomousPolicy, policyEnvelope } from '../src/modules/agent-door/conformance/crypto.mjs'
import { harness } from './harness.mjs'

const version = '2026-07-28'
const eventsTool = 'inkwell.events.list'
const eventId = message => message.params._meta['com.runeditrun/eventId']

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

test('BASE-AGENT-010: agreement changes reach MCP subscribers and replay in order within current native access', { timeout: 45_000 }, async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { issuer: 'https://business.harbour.example', installationId: 'inkwell-test', kid: 'test', privateKey: pair.privateKey }
  const app = await harness({ bindings: {
    RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [signer.kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) }),
  } })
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
    const credentials = {
      origin: app.origin, signer, person, business: 'harbour', consent: 'event-test', agentId: 'agreement-follower',
      surface: { specialist: 'agreement operations', tools: [{ scope: 'agreements:read' }, { scope: 'events:read' }] },
      seq: 0, revision: 0,
    }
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
  } finally {
    await stream?.close()
    await app.close()
  }
})
