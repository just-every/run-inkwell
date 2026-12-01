import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type SourceBundle } from '../../modules/import-kit/src/d1/index'
import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { DoorError } from '../../modules/import-kit/src/door/protocol'

export const ACROBAT_CSV_NAMESPACE = 'acrobat-sign-agreements-csv'
const artifact = 'acrobat-sign-agreements.csv'
const maxBytes = 750_000
const maxRows = 1000
const maxAgreements = 100

const required = ['agreement id', 'agreement name', 'agreement status', 'created date', 'sender account', 'sender email']
const recipientColumns = ['signer email', 'signer first name', 'signer last name']
const fields = [...required, 'last event date', 'transaction date', ...recipientColumns]
const headers = [
 ...fields, ...Array.from({ length: 100 }, (_, i) => recipientColumns.map(field => field + ' ' + (i + 1))).flat(),
].flatMap(field => [
 field,
 field[0].toUpperCase() + field.slice(1),
 field.replace(/\b[a-z]/g, letter => letter.toUpperCase()),
 field.replace(/\b[a-z]/g, letter => letter.toUpperCase()).replace(/\bId\b/g, 'ID'),
])

type Recipient = { email: string; name: string }
type Agreement = {
 agreementId: string; title: string; status: string; createdAt: string; lastEventAt: string
 senderEmail: string; recipients: Recipient[]
}
export type AcrobatArchiveValue = {
 provider: 'acrobat-sign-csv'; account: string; sourceId: string; title: string
 metadata: Agreement; files: []
}
const identity = /^[A-Za-z0-9_-]{1,200}$/
const email = /^[^\s@]+@[^\s@]+$/
const validEmail = (value: string) => value.length <= 254 && email.test(value)

function isoDate(value: string) {
 // Adobe's download example uses ISO dates with a numeric offset and no colon.
 const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/.exec(value)
 if (!parts) return ''
 const local = new Date(parts[1] + 'Z')
 if (!Number.isFinite(+local) || !local.toISOString().startsWith(parts[1] + '.')) return ''
 const date = new Date(value)
 return Number.isFinite(+date) ? date.toISOString() : ''
}

const csvReasons: Record<string, string> = {
 invalid_csv: 'invalid quoting',
 duplicate_header: 'a repeated column name',
 width_mismatch: 'a different number of cells from the header',
}

function* rows(csv: string) {
 const parser = new CsvIntake(headers, { maxBytes, maxRecords: maxRows, maxRecordBytes: 48_000 })
 try {
  for (const character of csv.replace(/^\uFEFF/, '')) {
   const row = parser.row
   const result = parser.push(character)
   if (result !== undefined) yield { row, cells: JSON.parse(result) as Record<string, string> }
  }
  const result = parser.finish()
  if (result !== undefined) yield { row: parser.row, cells: JSON.parse(result) as Record<string, string> }
 } catch (error) {
  if (!(error instanceof DoorError)) throw error
  const reason = csvReasons[String(error.details?.reason)]
  throw new Error(`CSV row ${error.details?.row}: ${reason ?? `export exceeds the ${maxRows}-row or row-size limit`}.`)
 }
}

function readRecipients(cells: Map<string, string>, warn: (code: string, message: string) => void) {
 const recipients: Recipient[] = []
 for (const field of cells.keys()) {
  const match = /^signer email( \d+)?$/.exec(field)
  if (!match) continue
  const suffix = match[1] ?? ''
  const email = cells.get(field)!
  const name = [cells.get('signer first name' + suffix), cells.get('signer last name' + suffix)].filter(Boolean).join(' ')
  if (!email && !name) continue
  if (!validEmail(email) || name.length > 500) {
   warn('RECIPIENT_SKIPPED', `Signer${suffix} needs a valid email and a name of at most 500 characters.`)
   continue
  }
  recipients.push({ email, name })
 }
 return recipients
}

export function readAcrobatCsv(input: unknown): { source: SourceBundle; mapping: ImportMapping; digest: string } {
 if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input) > maxBytes) {
  throw new Error(`Supply an Adobe Acrobat Sign Agreements CSV of at most ${maxBytes} UTF-8 bytes.`)
 }
 const bytes = Buffer.from(input)
 const digest = sha256(bytes)
 const source: SourceBundle = {
  records: [], diagnostics: [],
  artifacts: [{ name: artifact, sha256: digest, size: bytes.length, original: { status: 'available', base64: bytes.toString('base64') } }],
 }
 let account = ''
 let rowCount = 0
 const groups = new Map<string, { agreement: Agreement; row: number; conflicted: boolean; recipients: Map<string, Recipient> }>()
 for (const { row, cells: fields } of rows(input)) {
  const cells = new Map(Object.entries(fields).map(([field, value]) => [field.toLowerCase(), value.trim()]))
  if (Object.keys(fields).length !== cells.size) throw new Error('The export repeats a column name.')
  if (++rowCount === 1) {
   const missing = required.filter(field => !cells.has(field))
   if (missing.length) throw new Error('This Agreements CSV is missing columns: ' + missing.join(', ') + '.')
  }
  if ([...cells.values()].every(value => !value)) continue
  const senderAccount = cells.get('sender account')!
  // Adobe IDs define source custody. A file cannot mix customer accounts.
  if (identity.test(senderAccount)) {
   if (account && account !== senderAccount) throw new Error(`CSV row ${row}: each export must contain a single Adobe Sender account.`)
   account = senderAccount
  }
  const agreementId = cells.get('agreement id')!
  const warn = (code: string, message: string) => source.diagnostics.push({
   severity: 'warning', code, message: `CSV row ${row}: ${message}`, location: { artifact, row },
  })
  const title = cells.get('agreement name')!, status = cells.get('agreement status')!, senderEmail = cells.get('sender email')!
  const createdAt = isoDate(cells.get('created date')!)
  const event = cells.get('last event date') || cells.get('transaction date') || ''
  const lastEventAt = isoDate(event)
  const invalid = [
   !identity.test(senderAccount) && 'Sender account',
   !identity.test(agreementId) && 'Agreement Id',
   (!title || title.length > 500) && 'Agreement Name',
   (!status || status.length > 80) && 'Agreement Status',
   !validEmail(senderEmail) && 'Sender email',
   !createdAt && 'Created date',
   event && !lastEventAt && (cells.get('last event date') ? 'Last Event Date' : 'Transaction date'),
  ].filter(Boolean)
  if (invalid.length) {
   warn('AGREEMENT_ROW_SKIPPED', `Agreement row skipped. Missing or invalid ${invalid.join(', ')}.`)
   continue
  }
  let group = groups.get(agreementId)
  const agreement = { agreementId, title, status, createdAt, lastEventAt, senderEmail, recipients: [] }
  const recipients = readRecipients(cells, warn)
  if (!group) {
   group = { agreement, row, conflicted: false, recipients: new Map() }
   groups.set(agreementId, group)
  }
  if (canonicalJson(group.agreement) !== canonicalJson(agreement)) {
   group.conflicted = true
   warn('AGREEMENT_CONFLICT', 'This agreement disagrees with an earlier row. The agreement will be skipped.')
   continue
  }
  for (const recipient of recipients) {
   const key = canonicalJson(recipient)
   if (group.recipients.has(key)) warn('DUPLICATE_RECIPIENT', 'A repeated recipient entry was collapsed.')
   group.recipients.set(key, recipient)
  }
 }
 if (!rowCount) throw new Error('The Agreements CSV has no data rows.')
 if (groups.size > maxAgreements) throw new Error(`Import at most ${maxAgreements} agreements per file. Use Adobe’s date filters to split the export.`)
 for (const { agreement, row, conflicted, recipients } of groups.values()) {
  if (conflicted) continue
  const sourceId = account + ':' + agreement.agreementId
  const payload = { ...agreement, recipients: [...recipients.keys()].sort().map(key => recipients.get(key)!) }
  source.records.push({
   namespace: ACROBAT_CSV_NAMESPACE, kind: 'agreement', sourceId, payload,
   payloadHash: sha256(canonicalJson(payload)), artifactHash: digest, location: { artifact, row },
  })
 }
 const mapping: ImportMapping = {
  version: '1',
  map(record) {
   const metadata = record.payload as Agreement
   const value = {
    provider: 'acrobat-sign-csv', account, sourceId: 'acrobat:' + record.sourceId,
    title: metadata.title, metadata, files: [],
   } satisfies AcrobatArchiveValue
   return { effects: [{ targetKind: 'archive', targetId: sha256(value.sourceId), value }] }
  },
 }
 return { source, mapping, digest }
}
