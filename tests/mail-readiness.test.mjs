import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const recipient = 'signer@customer.example'
const records = {
  spf: 'TXT send.harbour.example v=spf1 include:mail-provider.example -all',
  dkim: 'TXT provider._domainkey.harbour.example p=c3ludGhldGljLXB1YmxpYy1rZXk=',
  dmarc: 'TXT _dmarc.harbour.example v=DMARC1; p=quarantine',
}
const form = values => new URLSearchParams(values)
const submissions = h => h.attempted().filter(message => message.to.includes(recipient))

async function prepare(h) {
  const pdf = await PDFDocument.create()
  pdf.addPage([612, 792])
  const pdfBase64 = Buffer.from(await pdf.save()).toString('base64')
  return (await h.command('envelope.prepare', {
    title: 'First invitation', filename: 'agreement.pdf', pdfBase64,
    signers: [{ name: 'First Signer', email: recipient }],
    fields: [{ id: 'signature', label: 'Signature', type: 'signature', signer: 0, page: 0, x: .1, y: .6, width: .4, height: .07 }],
  })).result.id
}

function dnsFixture(...initial) {
  const published = new Map()
  const queries = []
  const nameOf = kind => records[kind].split(' ')[1]
  const publish = kind => published.set(nameOf(kind), records[kind].split(' ').slice(2).join(' '))
  const remove = kind => published.delete(nameOf(kind))
  for (const kind of initial) publish(kind)
  const networkEdge = request => {
    const url = new URL(request.url)
    if (url.hostname !== 'cloudflare-dns.com') return
    const name = url.searchParams.get('name'), value = published.get(name)
    queries.push(name)
    assert.equal(url.pathname, '/dns-query')
    assert.equal(url.searchParams.get('type'), 'TXT')
    return Response.json(value ? { Status: 0, Answer: [{ name: name + '.', type: 16, data: JSON.stringify(value) }] } : { Status: 3 })
  }
  return { networkEdge, queries, publish, remove }
}

test('ADMIN-007: a missing provider DKIM record blocks the first invitation; publishing it releases exactly one', async () => {
  const dns = dnsFixture('spf', 'dmarc')
  const h = await harness({ recordMailOverride: false, networkEdge: dns.networkEdge })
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

    dns.publish('dkim')
    assert.match((await h.send('/setup/mail', undefined, h.owner)).value, /DKIM · Pass/)
    const approved = await h.command('envelope.approve', input, h.owner, 200, commandId)
    assert.equal(approved.result.status, 'awaiting_signature')
    assert.deepEqual((await h.command('envelope.approve', input, h.owner, 200, commandId)).result, approved.result)
    assert.equal(submissions(h).length, 1, 'replaying the approved command sends no duplicate')
    assert.match((await h.send('/setup/mail', undefined, h.owner)).value, /accepted the first production invitation/)

    dns.remove('dkim')
    const before = dns.queries.length
    await h.command('envelope.approve', { id: await prepare(h), eligible: true })
    assert.equal(dns.queries.length, before, 'the durable first-send milestone ends the gate')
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

test('ADMIN-007: the scheduled first invitation rechecks DNS when it becomes due', async () => {
  const dns = dnsFixture('spf', 'dkim', 'dmarc')
  const h = await harness({ recordMailOverride: false, networkEdge: dns.networkEdge })
  try {
    assert.equal((await h.send('/setup/mail', form({ action: 'records', ...records }), h.owner)).status, 303)
    const id = await prepare(h)
    const local = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16)
    const approved = await h.command('envelope.approve', { id, eligible: true, sendAt: { at: local, timeZone: 'America/Phoenix' } })
    const at = Date.parse(approved.result.scheduled.at)
    dns.remove('dkim')
    await h.scheduled(at)
    assert.equal(submissions(h).length, 0, 'a scheduled approval cannot bypass the first-send gate')

    dns.publish('dkim')
    await h.scheduled(at + 3_600_000)
    await h.scheduled(at + 7_200_000)
    assert.equal(submissions(h).length, 1, 'the next scheduled pass sends the pending invitation once')
  } finally { await h.close() }
})
