import assert from 'node:assert/strict'
import { test } from 'node:test'
import { harness, pdf } from './harness.mjs'

const recipient = 'signer@customer.example'
const records = {
  spf: 'TXT send.harbour.example v=spf1 include:mail-provider.example -all',
  dkim: 'TXT provider._domainkey.harbour.example p=c3ludGhldGljLXB1YmxpYy1rZXk=',
  dmarc: 'TXT _dmarc.harbour.example v=DMARC1; p=quarantine',
}
const form = values => new URLSearchParams(values)
const submissions = h => h.attempted().filter(message => message.to.includes(recipient))

async function prepare(h) {
  return (await h.command('envelope.prepare', {
    title: 'First invitation', filename: 'agreement.pdf', pdfBase64: await pdf(),
    signers: [{ name: 'First Signer', email: recipient }],
    fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .6, width: .4, height: .07 }],
  })).result.id
}

test('ADMIN-007: a missing provider DKIM record blocks the first invitation; publishing it releases exactly one', async () => {
  const published = new Map([records.spf, records.dmarc].map(record => {
    const [, name, ...value] = record.split(' ')
    return [name, value.join(' ')]
  }))
  const queries = []
  const h = await harness({
    recordMailOverride: false,
    networkEdge: request => {
      const url = new URL(request.url)
      if (url.hostname !== 'cloudflare-dns.com') return
      const name = url.searchParams.get('name'), value = published.get(name)
      queries.push(name)
      assert.equal(url.pathname, '/dns-query')
      assert.equal(url.searchParams.get('type'), 'TXT')
      return Response.json(value ? { Status: 0, Answer: [{ name: name + '.', type: 16, data: JSON.stringify(value) }] } : { Status: 3 })
    },
  })
  try {
    assert.match((await h.send('/setup', undefined, h.owner)).value, /href="\/setup\/mail"/)
    const save = await h.send('/setup/mail', form({ action: 'records', ...records }), h.owner)
    assert.equal(save.status, 303)
    assert.equal(save.headers.get('location'), '/setup/mail')
    const page = await h.send('/setup/mail', undefined, h.owner)
    assert.equal(page.status, 200)
    assert.match(page.value, /SPF · Pass/)
    assert.match(page.value, /DKIM · Fail/)
    assert.match(page.value, /DMARC · Pass/)
    assert.ok(page.value.includes(`<code>${records.dkim}</code> · Missing`), 'the owner sees the exact DKIM record to publish')
    assert.equal(h.sent(), 0, 'DNS inspection sends no test email')
    assert.equal((await h.send('/setup', form({ confirm: 'yes' }), h.owner)).status, 303)

    const id = await prepare(h), commandId = crypto.randomUUID()
    const input = { id, eligible: true }
    const blocked = await h.command('envelope.approve', input, h.owner, 409, commandId)
    assert.equal(blocked.code, 'mail_not_ready')
    assert.equal((await h.send('/api/inkwell/envelopes/' + id, undefined, h.owner)).value.envelope.status, 'prepared')
    assert.equal(submissions(h).length, 0)

    const [, name, value] = records.dkim.split(' ')
    published.set(name, value)
    assert.match((await h.send('/setup/mail', undefined, h.owner)).value, /DKIM · Pass/)
    const approved = await h.command('envelope.approve', input, h.owner, 200, commandId)
    assert.equal(approved.result.status, 'awaiting_signature')
    assert.deepEqual((await h.command('envelope.approve', input, h.owner, 200, commandId)).result, approved.result)
    assert.equal(submissions(h).length, 1, 'replaying the approved command sends no duplicate')
    assert.match((await h.send('/setup/mail', undefined, h.owner)).value, /accepted the first production invitation/)

    published.delete(name)
    const before = queries.length
    await h.command('envelope.approve', { id: await prepare(h), eligible: true })
    assert.equal(queries.length, before, 'the durable first-send milestone ends the gate')
    assert.equal(submissions(h).length, 2)
  } finally { await h.close() }
})

test('ADMIN-007: only the signed-in owner can explicitly record an override', async () => {
  const h = await harness({ recordMailOverride: false })
  try {
    const id = await prepare(h)
    await h.command('envelope.approve', { id, eligible: true }, h.owner, 409)
    const admin = await h.invite('admin@harbour.example', 'admin')
    const override = form({ action: 'override', confirm: 'yes', reason: 'Provider already verified this domain.' })
    const anonymous = await h.send('/setup/mail')
    assert.equal(anonymous.status, 303)
    assert.equal(anonymous.headers.get('location'), '/signin?returnTo=%2Fsetup%2Fmail')
    assert.equal((await h.send('/setup/mail', undefined, admin)).status, 403)
    assert.equal((await h.send('/setup/mail', override)).status, 401)
    assert.equal((await h.send('/setup/mail', override, admin)).status, 403)
    assert.equal((await h.send('/setup/mail', override, h.owner, { origin: 'https://elsewhere.example' })).status, 403)
    assert.equal((await h.send('/setup/mail', override, h.owner, { authorization: 'Bearer invalid' })).status, 403)
    assert.equal((await h.send('/setup/mail', form({ action: 'override', reason: 'Unconfirmed' }), h.owner)).status, 400)
    assert.equal(submissions(h).length, 0)

    assert.equal((await h.send('/setup/mail', override, h.owner)).status, 303)
    assert.equal((await h.send('/setup/mail', override, h.owner)).status, 303)
    const page = (await h.send('/setup/mail', undefined, h.owner)).value
    assert.match(page, /An owner override allows the first production invitation/)
    assert.match(page, /Provider already verified this domain/)
    const audit = (await h.send('/api/inkwell/audit', undefined, h.owner)).value.entries
    assert.equal(audit.filter(entry => entry.action === 'mail.readiness.overridden' && entry.target === 'mail:harbour.example').length, 1)
    await h.command('envelope.approve', { id, eligible: true })
    assert.equal(submissions(h).length, 1)
  } finally { await h.close() }
})
