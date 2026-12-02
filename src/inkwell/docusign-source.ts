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

// Search windows can overlap, but each individual result set must be complete.
function pages(value: unknown, key: string, account: string) {
 const responses = list(value, `${key} pages`)
 let position = 0, total: number | undefined
 return responses.flatMap((response, index) => {
  const empty = response[key] === undefined && String(response.resultSetSize) === '0'
  const rows = empty ? [] : list(response[key], key)
  insist(response.resultSetSize === undefined || Number(response.resultSetSize) === rows.length,
   `The ${key} page size differs from the exported row count.`)
  insist(response.startPosition === undefined || Number(response.startPosition) === position,
   `The Docusign ${key} export has a missing or overlapping page.`)
  position += rows.length
  if (response.totalSetSize !== undefined) {
   const declared = Number(response.totalSetSize)
   insist(Number.isSafeInteger(declared) && declared >= position && (total === undefined || total === declared),
    `Inconsistent Docusign ${key} total.`)
   total = declared
  }
  if (rows.length && response.endPosition !== undefined)
   insist(Number(response.endPosition) === position - 1, `Inconsistent Docusign ${key} end position.`)
  for (const uri of [response.nextUri, response.previousUri])
   insist(!differentPathId(uri, 'accounts', account), `The Docusign ${key} page belongs to a different account.`)
  if (response.nextUri || response.continuationToken) {
   insist(index + 1 < responses.length, `The Docusign ${key} export has a missing next page.`)
  } else {
   insist(total === undefined || total === position, `The saved ${key} pages do not cover the declared total.`)
   position = 0
   total = undefined
  }
  return rows
 })
}

function differentPathId(uri: unknown, segment: 'accounts' | 'envelopes' | 'documents', expected: string) {
 if (typeof uri !== 'string') return false
 const match = new RegExp(`/${segment}/([^/?#]+)`, 'i').exec(uri.split(/[?#]/, 1)[0])
 return Boolean(match && match[1].toLowerCase() !== expected.toLowerCase())
}

export const entities = ['users', 'envelopes', 'recipients', 'documents', 'certificates', 'auditEvents', 'customFields', 'attachments'] as const
export type Entity = typeof entities[number]
export type SourceItem = { entity: Entity; id: string; envelopeId?: string }
type Child = SourceItem & { problem?: string }

function grouped(response: Obj, fields: string[]) {
 return fields.flatMap(key => response[key] === undefined ? [] : list(response[key], key))
}
const credentialFields = new Set(['accesscode', 'password', 'clientsecret', 'accesstoken', 'refreshtoken',
 'recipientsigninguri', 'recipientviewurl', 'signingurl', 'signinguri', 'activationaccesscode', 'locktoken',
 'onetimepassword', 'access_token', 'refresh_token', 'apipassword', 'forgottenpasswordinfo',
 'cardnumber', 'cvnumber', 'tokenizedcard', 'documentbase64', 'signerattachmentbase64'])
const recipientTypes = ['signers', 'carbonCopies', 'certifiedDeliveries', 'inPersonSigners', 'agents', 'editors',
 'intermediaries', 'witnesses', 'notaries', 'seals', 'participants']

export function readDocusignSource(input: Obj) {
 insist(input.format === 'docusign-esign-rest-v2.1' && typeof input.accountId === 'string' &&
  (docusignId.test(input.accountId) || /^\d{1,20}$/.test(input.accountId)), 'Supply a Docusign eSignature v2.1 export with its account ID.')
 insist(Object.keys(input).every(key => ['format', 'accountId', 'userPages', 'envelopePages', 'deletedFolderPages', 'byEnvelope'].includes(key)),
  'The Docusign export has an unsupported response set. See the file format.')
 const account = input.accountId.toLowerCase()
 const users = pages(input.userPages, 'users', account)
 const envelopes = pages(input.envelopePages, 'envelopes', account).map(row => ({ row, deleted: false }))
 const deleted = input.deletedFolderPages === undefined ? [] : pages(input.deletedFolderPages, 'envelopes', account)
 envelopes.unshift(...deleted.map(row => ({ row, deleted: true })))
 insist(users.length <= 250 && envelopes.length <= 250, 'An upload may include up to 250 users and 250 envelopes.', 413)
 const details = sourceObject(input.byEnvelope, 'byEnvelope')
 const ids = new Set(envelopes.map(({ row }) => String(row.envelopeId).toLowerCase()))
 const byId = new Map<string, unknown>()
 for (const [id, detail] of Object.entries(details)) {
  const key = id.toLowerCase()
  insist(ids.has(key) && !byId.has(key), 'Envelope details need a unique matching envelope in the listing.')
  byId.set(key, detail)
 }
 return { account, users, envelopes, details: byId }
}

export async function readDocusignEvidence(account: string, id: string, listing: Obj, entry: unknown) {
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
 const attachmentRows = [...grouped(attachments, ['attachments']), ...grouped(envelope, ['envelopeAttachments'])]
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
  if (key === 'envelopeAttachments') return undefined // Reported separately with its source access boundary.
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
 const sender = envelope.sender as Obj | undefined
 const listedSender = listing.sender as Obj | undefined
 const foreignAccount = [sender?.accountId, listedSender?.accountId].some(value =>
  value !== undefined && String(value).toLowerCase() !== account)
 const uris = [listing.uri, envelope.envelopeUri, envelope.recipientsUri, envelope.documentsUri, envelope.certificateUri,
  ...documentRows.map(row => row.uri)]
 const foreignPath = uris.some(uri => differentPathId(uri, 'envelopes', id) || differentPathId(uri, 'accounts', account))
 const reason = foreignAccount ? 'The source sender belongs to a different Docusign account.'
  : foreignPath || (documents.envelopeId !== undefined && String(documents.envelopeId).toLowerCase() !== id.toLowerCase()) ||
   documentRows.some(row => differentPathId(row.uri, 'documents', String(row.documentId)))
   ? 'The saved responses identify a different source account, envelope or document.'
  : String(envelope.envelopeId).toLowerCase() !== id.toLowerCase() || envelope.status !== listing.status
  ? 'Missing or inconsistent envelope detail.'
  : !string(envelope.emailSubject) || !instant(envelope.createdDateTime) ? 'The source title or creation instant is missing.'
  : !allRecipients.length || (recipients.recipientCount !== undefined && Number(recipients.recipientCount) !== allRecipients.length) ? 'The recipient export is incomplete.'
  : !auditRows.length ? 'No provider audit events were supplied.'
  : !documentRows.some(row => row.documentId !== 'certificate') || needsFiles || (complete && !artifacts.some(file => file.sourceId === 'certificate'))
   ? 'Required source PDFs or the completion certificate are unavailable.'
  : Buffer.byteLength(canonical(evidence)) > 700_000 ? 'The envelope metadata exceeds the 700 KB custody limit.' : undefined
 const uncollected = ['customFields', 'attachments'].filter(key =>
  detail[key] === undefined && (string(envelope[key + 'Uri']) || string(listing[key + 'Uri'])))
 return { evidence, children, blobs, signers, reason, uncollected, omitted: [...omitted].sort() }
}
