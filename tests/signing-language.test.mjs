import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { harness } from './harness.mjs'

const field = (id, signer) => ({ id, signer, label: 'Signature', type: 'signature', page: 0, x: .1, y: .3 + signer * .2, width: .4, height: .07 })
const link = (message, kind) => '/api' + new URL(message.text.match(new RegExp(`http://[^\\s]+/${kind}/[^\\s]+`))[0]).pathname
const differentCode = code => code === '000000' ? '111111' : '000000'

async function pdfText(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: bytes, standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).pathname })
  try {
    const pdf = await task.promise, pages = []
    for (let i = 1; i <= pdf.numPages; i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map(item => item.str).join(' '))
    return pages.join(' ')
  } finally { await task.destroy() }
}

test('SIGNX-007: the local mail capture and public signing routes use each recipient’s language and preserve the signed evidence', async () => {
  const h = await harness()
  try {
    const doc = await PDFDocument.create(); doc.addPage([612, 792])
    const spanish = { name: 'Ana Ortiz', email: 'ana@harbour.example', language: 'es', order: 1 }
    const english = { name: 'Ben Morgan', email: 'ben@harbour.example', order: 2 }
    const copy = { name: 'Lucía Torres', email: 'lucia@harbour.example', language: 'es' }
    const input = { title: 'Harbour agreement', filename: 'agreement.pdf', pdfBase64: Buffer.from(await doc.save()).toString('base64'), signers: [spanish, english], copies: [copy], fields: [field('ana', 0), field('ben', 1)] }
    await h.command('envelope.prepare', { ...input, signers: [{ ...spanish, language: 'fr' }, english] }, h.owner, 400)
    const { id } = (await h.command('envelope.prepare', input)).result
    await h.command('envelope.approve', { id, eligible: true })

    const invitation = await h.mail(spanish.email, 'Firme: Harbour agreement')
    assert.match(invitation.text, /Por favor, revise y firme/)
    assert.match(invitation.html, /Revise la solicitud/)
    const ana = link(invitation, 'sign')
    const get = async (path, cookie = '') => {
      const response = await h.send(path, undefined, cookie)
      assert.equal(response.status, 200)
      return response.value
    }
    const initial = await get(ana)
    assert.equal(initial.language, 'es')
    assert.match(initial.disclosure.title, /registros y firmas electrónicas/)
    assert.equal(initial.verified, false)
    assert.equal((await h.send(ana + '/document')).status, 401)
    await h.post(ana + '/code', {}, '')
    const code = (await h.mail(spanish.email, 'Su código de verificación')).text.match(/\b\d{6}\b/)[0]
    const cooldown = await h.post(ana + '/code', {}, '', 429)
    assert.equal(cooldown.value.error, 'Espere un minuto antes de solicitar otro código de verificación.')
    const session = (await h.post(ana + '/verify', { code }, '')).cookie

    const translated = await get(ana + '?language=en', session)
    assert.equal(translated.language, 'en')
    assert.notEqual(initial.disclosure.version, translated.disclosure.version)
    await h.post(ana + '/disclosure', { language: 'en', version: translated.disclosure.version, agree: true }, session)
    const signing = { values: { ana: spanish.name }, consent: true, language: 'es', commandId: crypto.randomUUID() }
    await h.post(ana + '/sign', signing, session, 403)
    await h.post(ana + '/disclosure', { language: 'es', version: translated.disclosure.version, agree: true }, session, 409)
    await h.post(ana + '/disclosure', { language: 'es', version: initial.disclosure.version, agree: true }, session)
    const signed = await h.post(ana + '/sign', signing, session)
    assert.equal(signed.value.result.status, 'awaiting_signature')
    assert.deepEqual((await h.post(ana + '/sign', signing, session)).value, signed.value)

    const ben = link(await h.mail(english.email, 'Please sign: Harbour agreement'), 'sign')
    assert.equal((await get(ben)).language, 'en')
    await h.post(ben + '/code', {}, '')
    const benCode = (await h.mail(english.email, 'Your Inkwell verification code')).text.match(/\b\d{6}\b/)[0]
    const benSession = (await h.post(ben + '/verify', { code: benCode }, '')).cookie
    await h.agree(ben, benSession)
    await h.post(ben + '/sign', { values: { ben: english.name }, consent: true, commandId: crypto.randomUUID() }, benSession)

    const completion = await h.mail(spanish.email, 'Completado: Harbour agreement')
    assert.match(completion.text, /Aquí está su copia final, con el PDF firmado y su certificado/)
    assert.match(completion.html, /Abra su copia final/)
    assert.match((await h.mail(english.email, 'Completed: Harbour agreement')).text, /Everyone has signed/)
    assert.match((await h.mail(copy.email, 'Completado: Harbour agreement')).text, /Todas las personas han firmado/)
    const completedCopy = link(completion, 'copy')
    assert.equal((await get(completedCopy)).language, 'es')
    await h.post(completedCopy + '/code', {}, '')
    const copyCodeMail = await h.mail(spanish.email, 'Su código de Inkwell para una copia final')
    assert.match(copyCodeMail.text, /Caduca en 10 minutos/)
    const copyCode = copyCodeMail.text.match(/\b\d{6}\b/)[0]
    const copyCooldown = await h.post(completedCopy + '/code', {}, '', 429)
    assert.equal(copyCooldown.value.error, 'Espere un minuto antes de solicitar otro código.')
    const wrongCopyCode = await h.post(completedCopy + '/verify', { code: differentCode(copyCode) }, '', 401)
    assert.equal(wrongCopyCode.value.error, 'El código es incorrecto.')
    assert.equal(wrongCopyCode.cookie, undefined)
    const copySession = (await h.post(completedCopy + '/verify', { code: copyCode }, '')).cookie
    assert.equal((await get(completedCopy, copySession)).verified, true)

    const audit = (await get(`/api/inkwell/envelopes/${id}/artifacts/audit`, h.owner)).envelope
    assert.deepEqual(audit.signers.map(signer => signer.signingLanguage), ['es', 'en'])
    const acceptances = audit.events.filter(e => e.action === 'signer.disclosure_accepted' && e.detail.signer === 0)
    assert.deepEqual(acceptances.map(e => e.detail.language), ['en', 'es'])
    assert.notEqual(acceptances[0].detail.disclosureSha256, acceptances[1].detail.disclosureSha256)
    const event = audit.events.find(e => e.action === 'signer.signed' && e.detail.signer === 0)
    assert.equal(event.detail.disclosureVersion, initial.disclosure.version)
    assert.equal(event.detail.language, 'es')
    assert.match(event.detail.statement, /firmar electrónicamente/)

    const cert = await h.send(ana + '/artifacts/certificate', undefined, session)
    assert.equal(cert.status, 200)
    const text = await pdfText(cert.bytes.slice())
    assert.match(text, /Signing language: English/)
    assert.match(text, /Certificado de finalización de Inkwell/)
    assert.match(text, /Idioma de firma: Español/)
    assert.equal((await get(`/api/inkwell/envelopes/${id}/verify`, h.owner)).ok, true)
    const archive = await get('/api/inkwell/archive', h.owner)
    const restored = await harness()
    try {
      const record = `/api/inkwell/envelopes/${id}`
      assert.equal((await restored.send(ana, undefined, session)).status, 404)
      assert.equal((await restored.send(record + '/artifacts/audit', undefined, restored.owner)).status, 404)
      await restored.post('/api/inkwell/archive/restore', { archive })
      const restoredAudit = await restored.send(record + '/artifacts/audit', undefined, restored.owner)
      assert.equal(restoredAudit.status, 200)
      assert.deepEqual(restoredAudit.value.envelope, audit)
      const restoredCertificate = await restored.send(record + '/artifacts/certificate', undefined, restored.owner)
      assert.equal(restoredCertificate.status, 200)
      assert.deepEqual(restoredCertificate.bytes, cert.bytes)
    } finally { await restored.close() }

    // An English invitation can still produce a Spanish signature and completion email.
    const switchedTitle = 'Different signing language'
    const switched = (await h.command('envelope.prepare', {
      ...input, title: switchedTitle, signers: [english], copies: [], fields: [field('ben', 0)],
    })).result
    await h.command('envelope.approve', { id: switched.id, eligible: true })
    const path = link(await h.mail(english.email, `Please sign: ${switchedTitle}`), 'sign')
    await h.post(path + '/code?language=es', {}, '')
    const switchedCode = (await h.mail(english.email, 'Su código de verificación')).text.match(/\b\d{6}\b/)[0]
    const incorrect = await h.post(path + '/verify?language=es', { code: differentCode(switchedCode) }, '', 401)
    assert.equal(incorrect.value.error, 'El código de verificación es incorrecto.')
    assert.equal(incorrect.cookie, undefined)
    const switchedSession = (await h.post(path + '/verify?language=es', { code: switchedCode }, '')).cookie
    const { disclosure: spanishDisclosure } = await get(path + '?language=es', switchedSession)
    await h.post(path + '/disclosure', { language: 'es', version: spanishDisclosure.version, agree: true }, switchedSession)
    assert.equal((await get(path, switchedSession)).language, 'es', 'the agreed language is restored when reopening the invitation')
    await h.post(path + '/sign', { values: { ben: english.name }, consent: true, language: 'es', commandId: crypto.randomUUID() }, switchedSession)
    assert.match((await h.mail(english.email, `Completado: ${switchedTitle}`)).text, /Todas las personas han firmado/)
  } finally { await h.close() }
})
