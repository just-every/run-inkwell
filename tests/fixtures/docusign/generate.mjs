import { writeFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'

const guid = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const accountId = guid('a', 1)
const company = 'North Coast Instruments'
const names = ['Miyu 高橋', 'Renée Lefèvre', 'Agnieszka Żak', 'Álvaro Núñez', 'Priya चौधरी']
const users = Array.from({ length: 48 }, (_, i) => ({
 userId: guid('b', i + 1), userName: i === 0 ? 'owner@example.com' : `${names[i % names.length]} ${i + 1}`,
 email: i === 0 ? 'owner@example.com' : `staff.${i + 1}@example.com`,
 userStatus: i === 47 ? 'Closed' : i === 46 ? 'ActivationSent' : 'Active',
 permissionProfileName: i === 45 ? 'DS Viewer' : i < 2 ? 'DS Admin' : 'DS Sender',
 userAddedToAccountDateTime: '2021-03-28T01:25:37+01:00',
}))
const page = (key, rows, start, total, nextUri = '') => ({
 resultSetSize: String(rows.length), startPosition: String(start), endPosition: String(start + rows.length - 1),
 totalSetSize: String(total), nextUri, [key]: rows,
})
const snapshot = {
 format: 'docusign-esign-rest-v2.1', accountId,
 userPages: [page('users', users.slice(0, 24), 0, 48, `/accounts/${accountId}/users?start_position=24`),
  page('users', users.slice(24), 24, 48)],
 envelopePages: [], deletedFolderPages: [], byEnvelope: {},
}

async function pdf(label) {
 const file = await PDFDocument.create({ updateMetadata: false })
 file.addPage([612, 792]).drawText(label, { x: 48, y: 720, size: 18 })
 return Buffer.from(await file.save()).toString('base64')
}

const listings = []
for (let i = 1; i <= 126; i++) {
 const id = guid('e', i), path = `/envelopes/${id}`
 const status = i % 13 === 0 ? 'voided' : i % 11 === 0 ? 'declined' : i === 123 ? 'sent' : 'completed'
 const sender = users[i === 125 ? 47 : i <= 5 ? 2 : i === 6 ? 3 : (i % 45)]
 const title = `${company} ${['仕入契約', 'Maintenance', 'Málaga', 'R&D', 'Zürich'][i % 5]} · ${i}`
 const envelope = {
  envelopeId: id, status, emailSubject: title, emailBlurb: i === 1
   ? ('Conditions – revisión, pièces jointes, 北極圏.\n').repeat(175) + 'End of legacy message.'
   : `Reference ${i} — see original documents.\nMerci.`,
  sender: { userId: sender.userId, userName: sender.userName, email: sender.email, accountId },
  createdDateTime: '2025-10-26T01:42:07+02:00', sentDateTime: '2025-10-26T03:18:06+01:00',
  statusChangedDateTime: '2025-11-01T19:22:33.421Z',
  recipientsUri: path + '/recipients', documentsUri: path + '/documents',
  attachmentsUri: path + '/attachments', customFieldsUri: path + '/custom_fields',
  ...(status === 'completed' ? { completedDateTime: '2025-11-02T03:20:08-05:00', certificateUri: path + '/documents/certificate' } : {}),
  ...(status === 'declined' ? { declinedDateTime: '2025-11-02T02:15:07-05:00' } : {}),
  ...(status === 'voided' ? { voidedDateTime: '2025-11-02T16:01:02+05:30', voidedReason: 'Replaced after supplier restructuring.' } : {}),
 }
 const { emailSubject, statusChangedDateTime } = envelope
 const summary = { envelopeId: id, status, emailSubject, statusChangedDateTime, uri: path }
 if (i === 124) snapshot.deletedFolderPages.push(page('envelopes', [summary], 0, 1))
 else listings.push(summary)
 const signers = [0, 1].map((n) => ({
  recipientId: String(n + 1), recipientIdGuid: guid('c', i * 3 + n),
  name: names[(i + n) % names.length], email: `recipient.${i}.${i === 1 ? 0 : n}@example.com`,
  routingOrder: i === 2 ? '1' : String(n + 1), status: status === 'completed' || n === 0 ? 'completed' : status === 'declined' ? 'declined' : 'sent',
  ...(status === 'completed' || n === 0 ? { signedDateTime: '2025-10-30T20:13:00+09:00' } : {}),
  ...(status === 'declined' && n === 1 ? { declinedDateTime: '2025-11-02T02:15:07-05:00', declinedReason: 'Terms superseded.' } : {}),
 }))
 const carbonCopies = i % 3 === 0 ? [{ recipientId: '3', recipientIdGuid: guid('c', i * 3 + 2),
  name: 'Bao 陳', email: 'records@example.com', routingOrder: '3', status: status === 'completed' ? 'completed' : 'created' }] : []
 const documentNames = [`Agreement ${i} – été.pdf`, ...(i % 4 === 0 ? [`Supplement ${i}.pdf`] : [])]
 const envelopeDocuments = documentNames.map((name, n) => ({
  documentId: String(n + 1), name, order: String(n + 1), type: n === 0 ? 'content' : 'supplemental',
  display: 'inline', includeInDownload: 'true', uri: `${path}/documents/${n + 1}`,
 }))
 const auditEvents = ['Created', 'Sent', status].map((action, n) => ({ eventFields: [
  { name: 'Action', value: action }, { name: 'UserName', value: n === 2 ? signers[0].name : sender.userName },
  { name: 'LogTime', value: [envelope.createdDateTime, envelope.sentDateTime, statusChangedDateTime][n] },
 ] }))
 const fields = {
  textCustomFields: [{ fieldId: '1', name: 'Purchase reference', value: `PO–${String(i).padStart(4, '0')}`, show: 'true', required: 'false' }],
  listCustomFields: [{ fieldId: '2', name: 'Region', listItems: ['EMEA', 'APAC'], value: i % 2 ? 'APAC' : 'EMEA', show: 'true', required: 'false' }],
 }
 const attachments = i % 25 === 0 ? [{
  attachmentId: guid('d', i), attachmentType: 'attachment', name: `ERP extract ${i}.csv`, label: 'Internal reconciliation',
 }] : []
 const pdfs = {}
 // The retained metadata for agreement 126 still names a source PDF that was never available to the export.
 if (i !== 126) for (const [n] of documentNames.entries()) pdfs[String(n + 1)] = await pdf(`North Coast archive | envelope ${i} | document ${n + 1}`)
 if (status === 'completed' && i !== 126) pdfs.certificate = await pdf(`Synthetic completion certificate | ${i}`)
 snapshot.byEnvelope[id] = { envelope, recipients: { signers, carbonCopies, recipientCount: String(signers.length + carbonCopies.length) },
  documents: { envelopeId: id, envelopeDocuments }, auditEvents: { auditEvents }, customFields: fields, attachments: { attachments }, pdfs }
}
// A saved search can overlap another date window. Count its repeated rows without duplicating the agreement.
listings.push(listings[0], listings[1])
snapshot.envelopePages.push(page('envelopes', listings.slice(0, 70), 0, 125, `/accounts/${accountId}/envelopes?start_position=70`),
 page('envelopes', listings.slice(70, 125), 70, 125), page('envelopes', listings.slice(125), 0, 2))
await writeFile(new URL('./account.json', import.meta.url), JSON.stringify(snapshot, null, 1) + '\n')
