import assert from 'node:assert/strict'
import surface from '../agent-surface.json' with { type: 'json' }
import { agreementPreparation, latestLocalAgent } from './agent-door-fixtures.mjs'
import { accessToken, autonomousPolicy, heldPolicy, policyEnvelope, seconds, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'

export async function afterStep({ step, args, result, tool, phase }) {
  if (step.id === 'prepare' && phase === 'autonomous') {
    const conflict = await tool(step.tool, { ...args, title: 'Changed agreement on the same operation key' })
    assert.equal(conflict.result?._meta?.['com.runeditrun/error']?.code, 'idempotency_conflict')
    const read = await tool('inkwell.envelopes.manage.manage_005', { id: result.id })
    const envelope = read.result?.structuredContent
    assert.equal(envelope?.status, 'prepared')
    const attribution = envelope.events.find(event => event.action === 'envelope.prepared')
    assert.equal(attribution.actor, `${attribution.preparedBy.agent.name} for ${attribution.preparedBy.for.name}`)
    assert.ok(attribution.preparedBy.agent.id)
    assert.ok(attribution.preparedBy.for.id)

    // The verifier snapshots a declared write with the same credential. Keep the
    // preparation-only credential narrow and witness its effect as Business.
    const local = await tool(step.tool, { ...args, idempotency_key: crypto.randomUUID() }, { client: 'local' })
    const localId = local.result?.structuredContent?.id
    assert.equal(local.status, 200)
    assert.ok(localId)
    assert.equal(local.result.content.some(item => item.type === 'resource_link'), false)
    assert.equal((await tool('inkwell.events.list', {}, { client: 'local' })).status, 403)
    const events = await tool('inkwell.events.list', {})
    const created = events.result.structuredContent.events.find(event => event.uri === 'inkwell://agreement/' + localId)
    assert.equal(created?.actor.kind, 'agent')
    assert.equal(created.actor.agent.id, latestLocalAgent)
  }
  if (step.id === 'verify') assert.equal(result.ok, true, 'native artifact and chain verification')
}
export default async function ({ tool, request, origin, cookie }) {
  const scoped = await tool('inkwell.envelopes.manage.manage_005', { id: crypto.randomUUID() }, { client: 'local' })
  assert.equal(scoped.status, 403)
  assert.equal(scoped.body.error.data.code, 'insufficient_scope')
  const revoked = await request(origin + '/api/inkwell/commands', { method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'agent.revoke', commandId: crypto.randomUUID(), input: { id: latestLocalAgent } }) })
  assert.equal(revoked.status, 200)
  const stopped = await tool('inkwell.drafts.prepare.prep_001', {}, { client: 'local' })
  assert.equal(stopped.status, 401, 'revocation stops the next local credential call')
  const missing = await tool('inkwell.envelopes.manage.manage_005', { id: crypto.randomUUID() })
  assert.equal(missing.result?._meta?.['com.runeditrun/error']?.code, 'resource_unavailable')
}

// Exercise the native detail and MCP doors with two signed Business subjects.
export async function agreementResourcesJourney(harness) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { issuer: 'https://business.example', installationId: crypto.randomUUID(), kid: 'agreement-journey', privateKey: pair.privateKey }
  const keys = { [signer.kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) }
  const app = await harness({ bindings: {
    RER_OWNER_CLAIM_ISSUER: signer.issuer,
    RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v: 1, issuer: signer.issuer, audience: 'self-host', subject: signer.installationId, keys }),
  } })
  try {
    const owner = { sub: crypto.randomUUID(), email: 'owner@harbour.example' }
    const sender = { sub: crypto.randomUUID(), email: 'sender@harbour.example' }
    const context = { origin: app.origin, signer, business: crypto.randomUUID(), consent: crypto.randomUUID(), seq: 0, revision: 0,
      person: owner, agentId: crypto.randomUUID(), surface }
    const iat = seconds()
    const settings = await signJws(pair.privateKey, signer.kid, 'rer-business-settings+jwt', {
      v: 1, iss: signer.issuer, aud: 'self-host', sub: signer.installationId, business: context.business,
      owner_id: owner.sub, email: owner.email, jti: crypto.randomUUID(), iat, exp: iat + 300, rev: 1,
      values: {}, logo: null, team: [{ id: sender.sub, email: sender.email, name: 'Agreement sender', role: 'member', invite: 1 }],
    })
    await app.post('/api/rer/business-settings', { settings }, '')
    const invite = await app.mail(sender.email)
    const inviteUrl = new URL(invite.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
    const member = (await app.post('/auth/confirm', { token: inviteUrl.searchParams.get('token') }, '', 303)).cookie
    const { actor } = (await app.send('/api/inkwell', undefined, member)).value
    await app.command('member.role', { operatorId: actor.id, role: 'sender' })
    const signedPolicy = await policyEnvelope(context, autonomousPolicy())
    await app.post('/api/rer/agent-policy', { policy: signedPolicy.policy }, '')

    const ownerToken = await accessToken(context)
    const senderContext = { ...context, person: sender, agentId: crypto.randomUUID() }
    const senderToken = await accessToken(senderContext, { scope: 'agreements:read' })
    const prepareOnly = await accessToken(context, { scope: 'agreements:prepare' })
    const mcp = (token, method, params = {}) => app.send('/mcp', { jsonrpc: '2.0', id: 1, method, params }, '', {
      ...(token ? { Authorization: `Bearer ${token}` } : {}), 'MCP-Protocol-Version': '2025-11-25',
    })
    const unauthenticated = await mcp(null, 'tools/list')
    assert.equal(unauthenticated.status, 401)
    const metadataPath = '/.well-known/oauth-protected-resource/mcp'
    assert.equal(unauthenticated.headers.get('www-authenticate'), `Bearer resource_metadata="${app.origin}${metadataPath}"`)
    const metadata = await app.send(metadataPath)
    assert.equal(metadata.status, 200)
    assert.equal(metadata.value.resource, app.origin + '/mcp')
    const tools = await mcp(ownerToken, 'tools/list')
    assert.equal(tools.status, 200)
    assert.deepEqual(tools.value.result.tools.map(tool => tool.name).sort(), surface.tools.map(tool => tool.name).sort())
    const read = (token, uri, requestState) => mcp(token, 'resources/read', { uri, requestState })
    const list = await mcp(senderToken, 'resources/templates/list')
    assert.equal(list.status, 200)
    assert.deepEqual(list.value.result.resourceTemplates.map(item => item.uriTemplate), ['inkwell://agreement/{id}', 'inkwell://agreements/{id}'])
    assert.deepEqual((await mcp(prepareOnly, 'resources/templates/list')).value.result.resourceTemplates, [])

    const input = { ...await agreementPreparation('customer draft'), idempotency_key: crypto.randomUUID() }
    const prepare = token => mcp(token, 'tools/call', { name: 'inkwell.drafts.prepare.prep_001', arguments: input })
    const prepared = await prepare(prepareOnly)
    assert.equal(prepared.status, 200)
    assert.equal(prepared.value.result?._meta?.['com.runeditrun/error']?.code, undefined)
    const { id } = prepared.value.result.structuredContent
    assert.equal(prepared.value.result.content.some(item => item.type === 'resource_link'), false)
    const replay = await prepare(ownerToken)
    assert.deepEqual(replay.value.result.structuredContent, { id })
    const link = replay.value.result.content.find(item => item.type === 'resource_link')
    assert.equal(link?.uri, `inkwell://agreements/${id}`)
    const narrowReplay = await prepare(prepareOnly)
    assert.deepEqual(narrowReplay.value.result.structuredContent, { id })
    assert.equal(narrowReplay.value.result.content.some(item => item.type === 'resource_link'), false)
    const path = `/api/inkwell/envelopes/${id}`
    const assertParity = async (token, cookie, access) => {
      const native = await app.send(path, undefined, cookie)
      assert.equal(native.status, 200)
      assert.equal(native.value.envelope.access, access)
      const answer = await read(token, link.uri)
      assert.equal(answer.status, 200)
      const [content] = answer.value.result.contents
      assert.equal(answer.value.result.contents.length, 1)
      assert.equal(content.uri, link.uri)
      assert.equal(content.mimeType, 'application/json')
      assert.equal(content._meta['com.runeditrun/untrusted'], true)
      assert.deepEqual(JSON.parse(content.text), native.value.envelope)
      return content.text
    }
    const ownerText = await assertParity(ownerToken, app.owner, 'edit')
    assert.equal(JSON.parse(ownerText).status, 'prepared')
    assert.equal(JSON.parse(ownerText).title, input.title)
    const unscoped = await read(prepareOnly, link.uri)
    assert.equal(unscoped.status, 403)
    assert.equal(unscoped.value.error.data.code, 'insufficient_scope')
    const foreignToken = await accessToken(context, { scope: 'agreements:read', business: crypto.randomUUID() })
    const foreign = await read(foreignToken, link.uri)
    assert.equal(foreign.status, 401)
    assert.equal(foreign.value.result, undefined)

    const assertHidden = async () => {
      assert.equal((await app.send(path, undefined, member)).status, 403)
      const hidden = await read(senderToken, link.uri)
      const missing = await read(senderToken, `inkwell://agreements/${crypto.randomUUID()}`)
      assert.equal(hidden.status, 200)
      assert.equal(hidden.status, missing.status)
      assert.deepEqual(hidden.value, missing.value)
      assert.equal(hidden.value.error.data.code, 'resource_unavailable')
      assert.equal(hidden.value.result, undefined)
    }
    await assertHidden()
    await app.command('envelope.share', { id, email: sender.email, access: 'view' })
    const senderText = await assertParity(senderToken, member, 'view')
    assert.equal(Object.hasOwn(JSON.parse(senderText), 'shares'), false)
    const budget = Buffer.byteLength(senderText, 'utf8')
    assert.ok(budget > senderText.length, 'the agreement contains multibyte customer text')
    const tokenWithBudget = bytes => accessToken(senderContext, { scope: 'agreements:read', resource_byte_budget: bytes })
    assert.equal((await read(await tokenWithBudget(budget), link.uri)).value.result.contents[0].text, senderText)
    const assertBudgetRefusal = refused => {
      assert.equal(refused.status, 200)
      assert.equal(refused.value.error.data.code, 'budget_exhausted')
      assert.equal(refused.value.result, undefined)
      assert.equal(JSON.stringify(refused.value).includes(input.title), false)
    }
    assertBudgetRefusal(await read(await tokenWithBudget(budget - 1), link.uri))
    const activity = await app.send('/agents', undefined, app.owner)
    assert.equal(activity.status, 200)
    assert.match(activity.value, /the request exceeded its budget/)
    await app.command('envelope.unshare', { id, operatorId: actor.id })
    await assertHidden()

    await app.command('envelope.share', { id, email: sender.email, access: 'view' })
    const current = (await app.send(path, undefined, member)).value.envelope
    const approvedBudget = Buffer.byteLength(JSON.stringify(current), 'utf8')
    const held = await policyEnvelope(context, heldPolicy(), { seq: 2, revision: 2 })
    await app.post('/api/rer/agent-policy', { policy: held.policy }, '')
    const pending = await read(await tokenWithBudget(approvedBudget), link.uri)
    assert.equal(pending.value.error.data.code, 'approval_required')
    const { approval: { id: approvalId }, requestState } = pending.value.error.data
    const approvalPath = `/agents/api/approvals/${approvalId}`
    const { approval } = (await app.send(approvalPath, undefined, member)).value
    const approved = await app.post(`${approvalPath}/approve`, {
      revision: approval.revision,
      summary_sha256: approval.summary_sha256,
    }, member)
    assert.equal(approved.value.approval.state, 'executed')
    const retained = await app.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(approvalId).first()
    assert.equal(Object.hasOwn(JSON.parse(retained.result), 'result'), false, 'the approval retains its receipt without a copy of the agreement')
    const approvedRead = await read(senderToken, link.uri, requestState)
    assert.deepEqual(JSON.parse(approvedRead.value.result.contents[0].text), current)
    assertBudgetRefusal(await read(await tokenWithBudget(approvedBudget - 1), link.uri, requestState))
    const differentGrant = await accessToken(senderContext, { scope: 'agreements:read', consent: crypto.randomUUID() })
    assert.equal((await read(differentGrant, link.uri, requestState)).value.error.data.code, 'invalid_arguments')
    await app.invite('second.reader@harbour.example', 'member')
    await app.command('envelope.share', { id, email: 'second.reader@harbour.example', access: 'view' })
    assertBudgetRefusal(await read(senderToken, link.uri, requestState))
    await app.command('envelope.unshare', { id, operatorId: actor.id })
    const noLongerShared = await read(senderToken, link.uri, requestState)
    assert.equal(noLongerShared.value.error.data.code, 'resource_unavailable')
    assert.equal(noLongerShared.value.result, undefined)
  } finally {
    await app.close()
  }
}
