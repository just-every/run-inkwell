import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PDFDocument } from 'pdf-lib'
import PizZip from 'pizzip'
import { harness } from './harness.mjs'
import { hubspotEdge } from './hubspot-edge.mjs'

const converter = 'https://word.harbour.example'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const paragraph = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const row = (...cells) => `<w:tr>${cells.map(text => `<w:tc>${paragraph(text)}</w:tc>`).join('')}</w:tr>`
const heading = 'Optional support terms'
const signature = '{{signature:1:Client signature}}'

function agreement(conditionalPricing = false) {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t xml:space="preserve">Client: [[client</w:t></w:r><w:r><w:t>Name]]</w:t></w:r></w:p>
    ${conditionalPricing ? paragraph('[[#includeSupport]]') : ''}
    <w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3600"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
      ${row('Service', 'Quantity', 'Amount USD')}
      ${row('[[#lineItems]][[description]]', '[[quantity]]', '[[lineTotalUsd]][[/lineItems]]')}
    </w:tbl>
    ${paragraph('Total USD: [[usdTotal]]')}
    ${conditionalPricing ? paragraph('[[/includeSupport]]') : ''}
    ${paragraph('[[#includeSupport]]')}${paragraph(heading)}${paragraph('[[/includeSupport]]')}
    ${paragraph(signature)}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>
  </w:body></w:document>`)
  return zip.generate({ type: 'base64', compression: 'DEFLATE' })
}

async function convert(docx) {
  if (process.env.INKWELL_TEST_SOFFICE) {
    await mkdir('.cache', { recursive: true })
    const dir = await mkdtemp(resolve('.cache', 'word-'))
    try {
      await writeFile(resolve(dir, 'agreement.docx'), new Uint8Array(docx))
      await promisify(execFile)(process.env.INKWELL_TEST_SOFFICE, [
        `-env:UserInstallation=${pathToFileURL(resolve(dir, 'profile')).href}`, '--headless',
        '--convert-to', 'pdf', '--outdir', dir, resolve(dir, 'agreement.docx'),
      ], { timeout: 25_000 })
      return await readFile(resolve(dir, 'agreement.pdf'))
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
  // Ordinary verification uses an isolated converter double. It reads the generated Word paragraphs
  // and cells after asserting the real table structure, with no dependency on a host Office install.
  const xml = new PizZip(docx).file('word/document.xml').asText()
  assert.equal([...xml.matchAll(/<w:tr>/g)].length, xml.includes('Total USD:') ? 4 : 0)
  assert.doesNotMatch(xml, /\[\[/)
  const decode = value => value.replace(/&(lt|gt|amp);/g, (_, entity) => ({ lt: '<', gt: '>', amp: '&' })[entity])
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792])
  for (const [index, p] of [...xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].entries()) {
    const text = [...p[1].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => decode(m[1])).join('')
    if (text.trim()) page.drawText(text, { x: 72, y: 720 - index * 24, size: 16 })
  }
  return pdf.save()
}

async function pdfText(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname })
  const pdf = await task.promise
  try {
    const pages = []
    for (let i = 1; i <= pdf.numPages; i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map(item => item.str).join(' '))
    return pages.join(' ').replace(/\s+/g, ' ')
  } finally { await task.destroy() }
}

test('PREP-012: the public API previews and signs a DOCX merge with line items, USD totals and conditional content', async () => {
  let conversions = 0, available = true, conversionError
  let pauseConversion
  const word = { filename: 'services.docx', docxBase64: agreement() }
  const crm = hubspotEdge()
  const options = {
    bindings: { WORD_CONVERTER_URL: converter, WORD_CONVERTER_AUTH: 'test-edge', HUBSPOT_ACCESS_TOKEN: 'synthetic-inkwell-1', HUBSPOT_ACCOUNT_ID: '7249' },
    networkEdge: async request => {
      if (new URL(request.url).origin !== converter) return crm.networkEdge(request)
      if (!available) return new Response('Unavailable', { status: 503 })
      assert.equal(request.url, converter + '/forms/libreoffice/convert')
      assert.equal(request.method, 'POST')
      assert.equal(request.headers.get('authorization'), 'Basic test-edge')
      const body = await request.formData(), file = body.get('files')
      assert.equal(file.name, 'agreement.docx')
      conversions++
      if (pauseConversion) await pauseConversion()
      try {
        return new Response(await convert(await file.arrayBuffer()), { headers: { 'content-type': 'application/pdf' } })
      } catch (error) {
        conversionError = error
        return new Response(null, { status: 502 })
      }
    },
  }
  const h = await harness(options)
  try {
    const merge = { clientName: 'Acme & Partners <USA>', includeSupport: true, lineItems: [
      { description: 'Discovery workshop', quantity: 2, unitPriceCents: 15250 },
      { description: 'Implementation', quantity: 3, unitPriceCents: 8000 },
      { description: 'Handover', quantity: 1, unitPriceCents: 5500 },
    ] }
    const sample = { ...merge, clientName: 'Sample client' }
    await h.post('/api/inkwell/templates/word-preview', { ...word, merge: sample }, '', 401)
    const samplePdf = await h.post('/api/inkwell/templates/word-preview', { ...word, merge: sample })
    assert.match(await pdfText(samplePdf.bytes), /Sample client/)
    const conditional = { ...word, docxBase64: agreement(true) }
    const withoutPricing = await h.post('/api/inkwell/templates/word-preview', { ...conditional, merge: { clientName: 'Conditional client', includeSupport: false } })
    const withoutPricingText = await pdfText(withoutPricing.bytes)
    assert.match(withoutPricingText, /Conditional client/)
    assert.doesNotMatch(withoutPricingText, /Total USD|Optional support terms/)
    const needsPricing = await h.post('/api/inkwell/templates/word-preview', { ...conditional, merge: { clientName: 'Conditional client', includeSupport: true } }, h.owner, 400)
    assert.match(needsPricing.value.error, /Missing required Word merge value: lineItems/)
    const { id: templateId } = (await h.command('template.save', { title: 'Services agreement', word, merge: sample, roles: [{ role: 'Client' }] })).result
    const listed = (await h.send('/api/inkwell/templates', undefined, h.owner)).value.templates.find(t => t.id === templateId)
    assert.equal(listed.word.filename, word.filename)
    assert.equal(listed.word.sha256, digest(Buffer.from(word.docxBase64, 'base64')))
    assert.equal(listed.fields[0].origin, 'text_tag')

    const ownerId = (await h.send('/api/inkwell', undefined, h.owner)).value.actor.id
    const { token } = (await h.post('/api/inkwell/api-keys', {
      memberId: ownerId, name: 'Word template test', scopes: ['envelopes:prepare', 'envelopes:read', 'artifacts:read', 'envelopes:send'], commandId: crypto.randomUUID(),
    })).value
    const headers = { authorization: 'Bearer ' + token }
    await h.command('account.send_policy', { source: 'api', expectedVersion: 0, mode: 'autonomous' })

    const sign = async (email, fields) => {
      const invitation = await h.mail(email, 'Please sign:')
      assert.ok(invitation)
      const path = '/api/sign/' + new URL(invitation.text.match(/http:\/\/[^\s]+\/sign\/[^\s]+/)[0]).pathname.split('/').at(-1)
      await h.post(path + '/code', {}, '')
      const code = (await h.mail(email, 'verification code')).text.match(/\b\d{6}\b/)[0]
      const session = (await h.post(path + '/verify', { code }, '')).cookie
      await h.agree(path, session)
      await h.post(path + '/sign', { values: { [fields[0].id]: 'Mara Quinn' }, consent: true, timeZone: 'America/Chicago', commandId: crypto.randomUUID() }, session)
    }
    const run = async (includeSupport, email) => {
      const body = { templateId, merge: { ...merge, usdTotal: '$0.01', includeSupport }, recipients: [{ name: 'Mara Quinn', email }], commandId: crypto.randomUUID() }
      const prepared = await h.post('/api/v1/envelopes', body, '', 200, headers)
      const { id } = prepared.value.result, path = '/api/v1/envelopes/' + id
      const original = await h.send(path + '/artifacts/original', undefined, '', headers)
      assert.equal(original.status, 200)
      const draft = (await h.send(path, undefined, '', headers)).value.envelope
      assert.equal(draft.status, 'prepared')
      assert.equal(draft.originalSha256, digest(original.bytes))
      assert.equal(draft.events[0].detail.template.wordSourceSha256, listed.word.sha256)
      assert.equal(await h.mail(email, 'Please sign:'), undefined)
      const assertAgreement = async bytes => {
        const text = await pdfText(bytes)
        assert.match(text, /Acme & Partners <USA>/)
        assert.match(text, /Discovery workshop\s+2\s+\$305\.00\s+Implementation\s+3\s+\$240\.00\s+Handover\s+1\s+\$55\.00/)
        assert.match(text, /Total USD:\s*\$600\.00/)
        assert.equal(text.includes(heading), includeSupport)
        return text
      }
      await assertAgreement(original.bytes)
      await h.command('envelope.update', { id, pdfBase64: 'different' }, h.owner, 409)
      const calls = conversions
      available = false
      try {
        assert.deepEqual((await h.post('/api/v1/envelopes', body, '', 200, headers)).value, prepared.value)
        await h.post(path + '/send', { eligible: true, commandId: crypto.randomUUID() }, '', 200, headers)
        await sign(email, draft.fields)
      } finally { available = true }
      assert.equal(conversions, calls, 'Preview bytes are frozen through retry, sending and signing')
      const completed = (await h.send(path, undefined, '', headers)).value.envelope
      const signed = await h.send(path + '/artifacts/signed', undefined, '', headers)
      assert.equal(completed.status, 'completed')
      assert.equal(completed.originalSha256, draft.originalSha256)
      assert.equal(completed.signedSha256, digest(signed.bytes))
      const executedText = await assertAgreement(signed.bytes)
      assert.match(executedText, /Mara Quinn/)
      return { id, original: original.bytes }
    }
    const completed = await run(true, 'mara@clients.example')
    const beforeUpdate = conversions
    await h.command('template.update', { id: templateId, title: 'Updated services', roles: [{ role: 'Client' }] })
    assert.equal(conversions, beforeUpdate, 'A settings edit retains the Word source and sample PDF')
    await run(false, 'mara.second@clients.example')

    const outsider = await h.invite('sender@harbour.example', 'member')
    const outsiderId = (await h.send('/api/inkwell', undefined, outsider)).value.actor.id
    await h.command('member.role', { operatorId: outsiderId, role: 'sender' })
    const recipients = [{ name: 'Mara Quinn', email: 'unsent@clients.example' }]
    const beforeFailure = conversions
    const beforeRefusals = (await h.send('/api/v1/envelopes', undefined, '', headers)).value
    await h.command('template.use', { id: templateId, merge, recipients }, outsider, 404)
    await h.post('/api/v1/envelopes', { templateId, status: 'sent', merge, recipients, commandId: crypto.randomUUID() }, '', 409, headers)
    const { clientName, ...missing } = merge
    const refused = await h.post('/api/v1/envelopes', { templateId, merge: missing, recipients, commandId: crypto.randomUUID() }, '', 400, headers)
    assert.match(refused.value.error, /Missing required Word merge value: clientName/)
    assert.deepEqual((await h.send('/api/v1/envelopes', undefined, '', headers)).value, beforeRefusals)
    assert.equal(conversions, beforeFailure)
    assert.equal(await h.mail(recipients[0].email, 'Please sign:'), undefined)

    // A share may be downgraded while the installation's converter is rendering a replacement.
    await h.command('template.share', { id: templateId, email: 'sender@harbour.example', access: 'edit' })
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    pauseConversion = () => { entered.resolve(); return release.promise }
    const racingEdit = h.send('/api/inkwell/commands', {
      command: 'template.update', commandId: crypto.randomUUID(),
      input: { id: templateId, title: 'Stale editor update', word, merge: sample, roles: [{ role: 'Client' }] },
    }, outsider)
    try {
      await Promise.race([entered.promise, racingEdit.then(() => assert.fail('The editor should wait for conversion'))])
      await h.command('template.share', { id: templateId, email: 'sender@harbour.example', access: 'use' })
    } finally {
      pauseConversion = undefined
      release.resolve()
    }
    assert.equal((await racingEdit).status, 409)
    await h.command('template.unshare', { id: templateId, operatorId: outsiderId })

    const { id: crmId } = (await h.post('/api/inkwell/hubspot/prepare', {
      consent: true, recordType: 'contacts', recordId: '101', templateId, merge: { ...missing, clientName: 'Override attempt' },
      mergeMappings: [{ field: 'clientName', object: 'contacts', property: 'company' }], commandId: crypto.randomUUID(),
    })).value
    const crmPdf = await h.send(`/api/inkwell/envelopes/${crmId}/artifacts/original`, undefined, h.owner)
    assert.match(await pdfText(crmPdf.bytes), /Brightwater Medical/)
    assert.equal(await h.mail('nadia@brightwater.example', 'Please sign:'), undefined)

    const { token: testToken } = (await h.post('/api/inkwell/api-keys', {
      memberId: ownerId, name: 'Word template test mode', mode: 'test',
      scopes: ['envelopes:prepare', 'envelopes:read', 'artifacts:read', 'envelopes:send'], commandId: crypto.randomUUID(),
    })).value
    const testHeaders = { authorization: 'Bearer ' + testToken }
    const testRecipients = [{ name: 'Test recipient', email: 'test-word@clients.example' }]
    const { id: testId } = (await h.post('/api/v1/envelopes', {
      templateId, merge, recipients: testRecipients, commandId: crypto.randomUUID(),
    }, '', 200, testHeaders)).value.result
    const testPath = '/api/v1/envelopes/' + testId
    const testDraft = (await h.send(testPath, undefined, '', testHeaders)).value.envelope
    const testPdf = (await h.send(testPath + '/artifacts/original', undefined, '', testHeaders)).bytes
    assert.match(await pdfText(testPdf), /TEST MODE/)
    await h.command('envelope.update', { id: testId, title: 'Edited test draft', filename: testDraft.filename, signers: testRecipients, fields: testDraft.fields })
    assert.deepEqual((await h.send(testPath + '/artifacts/original', undefined, '', testHeaders)).bytes, testPdf)
    assert.equal((await h.send(testPath, undefined, '', headers)).status, 404)
    await h.post(testPath + '/send', { eligible: true, commandId: crypto.randomUUID() }, '', 200, testHeaders)
    assert.equal(await h.mail(testRecipients[0].email, 'Please sign:'), undefined)

    const { id: copyId } = (await h.command('envelope.copy', { id: completed.id })).result
    const copyPath = `/api/inkwell/envelopes/${copyId}`
    const copy = (await h.send(copyPath, undefined, h.owner)).value.envelope
    assert.equal(copy.events[0].detail.template.wordSourceSha256, listed.word.sha256)
    await h.command('envelope.update', {
      id: copyId, title: 'Copied Word agreement', filename: copy.filename, signers: recipients, fields: copy.fields,
    })
    assert.deepEqual((await h.send(copyPath + '/artifacts/original', undefined, h.owner)).bytes, completed.original)
    assert.equal((await h.send(copyPath + '/verify', undefined, h.owner)).value.ok, true)
    const archive = (await h.send('/api/inkwell/archive', undefined, h.owner)).value
    const restored = await harness(options)
    try {
      assert.equal((await restored.send(`/api/inkwell/templates/${templateId}/document`, undefined, restored.owner)).status, 404)
      await restored.post('/api/inkwell/archive/restore', { archive })
      assert.deepEqual((await restored.send(copyPath + '/artifacts/original', undefined, restored.owner)).bytes, completed.original)
      assert.equal((await restored.send(copyPath + '/verify', undefined, restored.owner)).value.ok, true)
      const { id } = (await restored.command('template.use', { id: templateId, merge, recipients })).result
      const restoredDraft = await restored.send(`/api/inkwell/envelopes/${id}/artifacts/original`, undefined, restored.owner)
      assert.match(await pdfText(restoredDraft.bytes), /Total USD:\s*\$600\.00/)
    } finally { await restored.close() }
  } catch (error) {
    throw conversionError ?? error
  } finally { await h.close() }
})
