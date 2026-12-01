import assert from 'node:assert/strict'
import { agreementPreparation, latestLocalAgent } from './agent-door-fixtures.mjs'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'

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
      person: owner, agentId: crypto.randomUUID(), surface: { tools: [], specialist: 'agreement operations' } }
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

    const ownerToken = await accessToken(context, { scope: 'agreements:prepare agreements:read' })
    const senderContext = { ...context, person: sender, agentId: crypto.randomUUID() }
    const senderToken = await accessToken(senderContext, { scope: 'agreements:read' })
    const prepareOnly = await accessToken(context, { scope: 'agreements:prepare' })
    const mcp = (token, method, params = {}) => app.send('/mcp', { jsonrpc: '2.0', id: 1, method, params }, '', {
      Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2025-11-25',
    })
    const read = (token, uri) => mcp(token, 'resources/read', { uri })
    const list = await mcp(senderToken, 'resources/templates/list')
    assert.equal(list.status, 200)
    assert.deepEqual(list.value.result.resourceTemplates.map(item => item.uriTemplate), ['inkwell://agreements/{id}'])
    assert.deepEqual((await mcp(prepareOnly, 'resources/templates/list')).value.result.resourceTemplates, [])

    const input = await agreementPreparation('customer draft')
    const prepared = await mcp(ownerToken, 'tools/call', {
      name: 'inkwell.drafts.prepare.prep_001', arguments: { ...input, idempotency_key: crypto.randomUUID() },
    })
    assert.equal(prepared.status, 200)
    assert.equal(prepared.value.result?._meta?.['com.runeditrun/error']?.code, undefined)
    const { id } = prepared.value.result.structuredContent
    const link = prepared.value.result.content.find(item => item.type === 'resource_link')
    assert.equal(link?.uri, `inkwell://agreements/${id}`)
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
    const refused = await read(await tokenWithBudget(budget - 1), link.uri)
    assert.equal(refused.status, 200)
    assert.equal(refused.value.error.data.code, 'budget_exhausted')
    assert.equal(refused.value.result, undefined)
    assert.equal(JSON.stringify(refused.value).includes(input.title), false)
    const activity = await app.send('/agents', undefined, app.owner)
    assert.equal(activity.status, 200)
    assert.match(activity.value, /the request exceeded its budget/)
    await app.command('envelope.unshare', { id, operatorId: actor.id })
    await assertHidden()
  } finally {
    await app.close()
  }
}
