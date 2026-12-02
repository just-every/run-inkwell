import { Buffer } from 'node:buffer'
import { PDFDocument } from 'pdf-lib'
import { canonical, insist, sha256, type Signer } from './model'
import type { DocusignEvidence } from './docusign-evidence'

export const DOCUSIGN_LIMIT = 8 * 1024 * 1024
export const docusignId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const offsetTime = /T.*(?:Z|[+-]\d{2}:\d{2})$/i
export const instant = (value: unknown): value is string =>
 typeof value === 'string' && offsetTime.test(value) && Number.isFinite(Date.parse(value))
export const emailAddress = (value: unknown): value is string =>
 typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

type Obj = Record<string, unknown>
export function sourceObject(value: unknown, label: string): Obj {
 insist(value && typeof value === 'object' && !Array.isArray(value), `Supply the Docusign ${label} object.`)
 return value as Obj
}
const string = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim())
function list(value: unknown, label: string) {
 insist(Array.isArray(value), `Supply the Docusign ${label} array.`)
 return value.map(row => sourceObject(row, label))
}

function pages(value: unknown, key: string) {
 const responses = list(value, `${key} pages`)
 insist(!responses.length || Number(responses[0].startPosition ?? 0) === 0, `The first Docusign ${key} page is missing.`)
 return responses.flatMap((response, index) => {
  const rows = list(response[key], key)
  insist(response.resultSetSize === undefined || Number(response.resultSetSize) === rows.length,
   `The ${key} page size differs from the exported row count.`)
  insist(!response.nextUri || index + 1 < responses.length, `The Docusign ${key} export has a missing next page.`)
  if (response.nextUri && response.endPosition !== undefined) {
   insist(Number(responses[index + 1].startPosition) === Number(response.endPosition) + 1,
    `The Docusign ${key} export has a missing page between saved responses.`)
  }
  return rows
 })
}

export const entities = ['users', 'envelopes', 'recipients', 'documents', 'certificates', 'auditEvents', 'customFields', 'attachments'] as const
export type Entity = typeof entities[number]
export type SourceItem = { entity: Entity; id: string; envelopeId?: string }
type Child = SourceItem & { problem?: string }

function grouped(response: Obj, fields: string[]) {
 return fields.flatMap(key => response[key] === undefined ? [] : list(response[key], key))
}
const credentialFields = new Set(['accesscode', 'password', 'clientsecret', 'accesstoken', 'refreshtoken',
 'recipientsigninguri', 'recipientviewurl', 'signingurl', 'signinguri'])
const recipientTypes = ['signers', 'carbonCopies', 'certifiedDeliveries', 'inPersonSigners', 'agents', 'editors',
 'intermediaries', 'witnesses', 'notaries', 'seals', 'participants']

export function readDocusignSource(input: Obj) {
 insist(input.format === 'docusign-esign-rest-v2.1' && typeof input.accountId === 'string' &&
  (docusignId.test(input.accountId) || /^\d{1,20}$/.test(input.accountId)), 'Supply a Docusign eSignature v2.1 export with its account ID.')
 insist(Object.keys(input).every(key => ['format', 'accountId', 'userPages', 'envelopePages', 'deletedFolderPages', 'byEnvelope'].includes(key)),
  'The Docusign export has an unsupported response set. See the file format.')
 const users = pages(input.userPages, 'users')
 const envelopes = pages(input.envelopePages, 'envelopes').map(row => ({ row, deleted: false }))
 const deleted = input.deletedFolderPages === undefined ? [] : pages(input.deletedFolderPages, 'envelopes')
 envelopes.unshift(...deleted.map(row => ({ row, deleted: true })))
 insist(users.length <= 250 && envelopes.length <= 250, 'An upload may include up to 250 users and 250 envelopes.', 413)
 const details = sourceObject(input.byEnvelope, 'byEnvelope')
 const ids = new Set(envelopes.map(({ row }) => row.envelopeId))
 insist(Object.keys(details).every(key => ids.has(key)), 'An envelope detail has no matching envelope in the listing.')
 return { account: input.accountId.toLowerCase(), users, envelopes, details }
}

export async function readDocusignEvidence(id: string, listing: Obj, entry: unknown) {
 const detail = entry === undefined ? {} : sourceObject(entry, 'envelope export')
 insist(Object.keys(detail).every(key => ['envelope', 'recipients', 'documents', 'auditEvents', 'customFields', 'attachments', 'pdfs'].includes(key)),
  'An envelope export has an unsupported response set. See the file format.')
 const envelope = detail.envelope === undefined ? {} : sourceObject(detail.envelope, 'envelope')
 const recipients = detail.recipients === undefined ? {} : sourceObject(detail.recipients, 'recipients')
 const documents = detail.documents === undefined ? {} : sourceObject(detail.documents, 'documents')
 const audit = detail.auditEvents === undefined ? {} : sourceObject(detail.auditEvents, 'audit events')
 const customFields = detail.customFields === undefined ? {} : sourceObject(detail.customFields, 'custom fields')
 const attachments = detail.attachments === undefined ? {} : sourceObject(detail.attachments, 'attachments')
 const files = detail.pdfs === undefined ? {} : sourceObject(detail.pdfs, 'PDF responses')
 const types = [...new Set([...recipientTypes, ...Object.keys(recipients).filter(key => Array.isArray(recipients[key]))])]
 const allRecipients = grouped(recipients, types)
 const documentRows = documents.envelopeDocuments === undefined ? [] : list(documents.envelopeDocuments, 'envelopeDocuments')
 const auditRows = audit.auditEvents === undefined ? [] : list(audit.auditEvents, 'auditEvents')
 const customRows = grouped(customFields, ['textCustomFields', 'listCustomFields'])
 const attachmentRows = attachments.attachments === undefined ? [] : list(attachments.attachments, 'attachments')
 const children: Child[] = []
 const add = (entity: Entity, value: unknown, problem?: string) => {
  const child = { entity, envelopeId: id, id: string(value) ? value : `row-${children.length + 1}`, problem }
  children.push(child)
  return child
 }
 for (const row of allRecipients) add('recipients', row.recipientId)
 for (const [i] of auditRows.entries()) add('auditEvents', String(i + 1))
 for (const row of customRows) add('customFields', row.fieldId ?? row.name)
 for (const row of attachmentRows) add('attachments', row.attachmentId, 'Developer attachment bytes and access rules are outside this import.')
 const seen = new Set<string>()
 const artifacts: DocusignEvidence['artifacts'] = []
 const blobs = new Map<string, Uint8Array>()
 const certificateDeclared = string(envelope.certificateUri ?? listing.certificateUri) || Object.hasOwn(files, 'certificate')
 const refs = documentRows.map(row => ({ id: row.documentId, name: row.name }))
 if (certificateDeclared && !refs.some(ref => ref.id === 'certificate')) refs.push({ id: 'certificate', name: 'Docusign certificate of completion.pdf' })
 for (const key of Object.keys(files)) if (!refs.some(ref => ref.id === key)) refs.push({ id: key, name: undefined })
 for (const ref of refs) {
  const child = add(ref.id === 'certificate' ? 'certificates' : 'documents', ref.id)
  if (!string(ref.id) || !string(ref.name)) { child.problem = 'No matching Docusign document listing and filename.'; continue }
  if (seen.has(ref.id)) { child.problem = 'Duplicate document ID in this listing.'; continue }
  seen.add(ref.id)
  const base64 = files[ref.id]
  if (typeof base64 !== 'string') { child.problem = 'Docusign PDF bytes were not included. A URI alone carries no file.'; continue }
  try {
   const bytes = Buffer.from(base64, 'base64')
   if (bytes.toString('base64') !== base64 || bytes.subarray(0, 5).toString() !== '%PDF-' ||
    !(await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount()) throw new Error('Invalid PDF')
   const kind = `provider-${artifacts.length}`
   artifacts.push({ kind, sourceId: ref.id, name: ref.name, sha256: await sha256(bytes) })
   blobs.set(kind, bytes)
  } catch { child.problem = 'The supplied response is not a readable base64 PDF.' }
 }
 const omitted = new Set<string>()
 const evidence = JSON.parse(JSON.stringify({ envelope, recipients, documents, audit, customFields, artifacts }, (key, value) => {
  if (!credentialFields.has(key.toLowerCase())) return value
  if (value) omitted.add(key)
  return undefined
 })) as DocusignEvidence
 // Separate projections feed ordinary envelope search. Provider roles and status stay in the original response.
 const signers: Signer[] = grouped(recipients, ['signers']).flatMap(row =>
  emailAddress(row.email) && string(row.name) ? [{ name: row.name, email: row.email,
   ...(typeof row.routingOrder === 'string' && /^\d+$/.test(row.routingOrder) ? { order: Number(row.routingOrder) } : {}),
   ...(instant(row.signedDateTime) ? { signedAt: row.signedDateTime } : {}) }] : [])
 const complete = envelope.status === 'completed'
 const needsFiles = children.some(child => child.problem && (child.entity === 'documents' || (complete && child.entity === 'certificates')))
 const reason = envelope.envelopeId !== id || envelope.status !== listing.status
  ? 'Missing or inconsistent envelope detail.'
  : !string(envelope.emailSubject) || !instant(envelope.createdDateTime) ? 'The source title or creation instant is missing.'
  : !allRecipients.length || (recipients.recipientCount !== undefined && Number(recipients.recipientCount) !== allRecipients.length) ? 'The recipient export is incomplete.'
  : !auditRows.length ? 'No provider audit events were supplied.'
  : !documentRows.some(row => row.documentId !== 'certificate') || needsFiles || (complete && !artifacts.some(file => file.sourceId === 'certificate'))
   ? 'Required source PDFs or the completion certificate are unavailable.'
  : Buffer.byteLength(canonical(evidence)) > 700_000 ? 'The envelope metadata exceeds the 700 KB custody limit.' : undefined
 return { evidence, children, blobs, signers, reason, omitted: [...omitted].sort() }
}
