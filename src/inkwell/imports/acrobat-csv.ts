import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type SourceBundle } from '../../modules/import-kit/src/d1/index'
import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { DoorError } from '../../modules/import-kit/src/door/protocol'

export const ACROBAT_CSV_NAMESPACE = 'acrobat-sign-agreements-csv'
export const ACROBAT_CSV_PROVIDER = 'acrobat-sign-csv'
const artifact = 'acrobat-sign-agreements.csv'
const maxBytes = 750_000
const maxRows = 1000
const maxAgreements = 100
const maxRecordBytes = 48_000

const required = ['agreement id', 'agreement name', 'agreement status', 'created date', 'sender account', 'sender email']
const recipientColumns = ['signer email', 'signer first name', 'signer last name']
const mappedColumns = new Set([...required, 'last event date', 'transaction date', ...recipientColumns,
 ...Array.from({ length: 100 }, (_, i) => recipientColumns.map(field => field + ' ' + (i + 1))).flat()])
const columnKey = (name: string) => name.trim().toLowerCase()

type Recipient = { email: string; name: string }
type Agreement = {
 agreementId: string; title: string; status: string; createdAt: string; lastEventAt: string
 senderEmail: string; recipients: Recipient[]
}
export type AcrobatArchiveValue = {
 provider: typeof ACROBAT_CSV_PROVIDER; account: string; sourceId: string; title: string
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

/** Discover the actual column names for preview before projecting the data rows. */
function readHeader(csv: string) {
 const prefix = csv.slice(0, maxRecordBytes + 1)
 const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y
 const columns: string[] = []
 for (let start = 0; start <= maxRecordBytes;) {
  field.lastIndex = start
  const cell = field.exec(prefix)!
  const end = field.lastIndex
  const separator = prefix[end]
  if (separator !== ',' && separator !== '\r' && separator !== '\n' && separator !== undefined) {
   throw new Error('CSV row 1: invalid quoting.')
  }
  columns.push(cell[1] === undefined ? cell[2] : cell[1].replaceAll('""', '"'))
  if (separator !== ',') return columns
  start = end + 1
 }
 throw new Error('CSV row 1: export exceeds the row-size limit.')
}

function* rows(csv: string, columns: string[]) {
 const parser = new CsvIntake(columns, { maxBytes, maxRecords: maxRows, maxRecordBytes })
 try {
  for (const character of csv) {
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
 const slots = new Set([...cells.keys()].flatMap(field => {
  const match = /^signer (?:email|first name|last name)( \d+)?$/.exec(field)
  return match ? [match[1] ?? ''] : []
 }))
 for (const suffix of slots) {
  const email = cells.get('signer email' + suffix) ?? ''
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

export function readAcrobatCsv(input: unknown) {
 if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input) > maxBytes) {
  throw new Error(`Supply an Adobe Acrobat Sign Agreements CSV of at most ${maxBytes} UTF-8 bytes.`)
 }
 const bytes = Buffer.from(input)
 const digest = sha256(bytes)
 const csv = input.replace(/^\uFEFF/, '')
 const columns = readHeader(csv)
 const keys = columns.map(columnKey)
 if (new Set(keys).size !== keys.length) throw new Error('The export repeats a column name.')
 const missing = required.filter(field => !keys.includes(field))
 if (missing.length) throw new Error('This Agreements CSV is missing columns: ' + missing.join(', ') + '.')
 const unmappedColumns = columns.filter(column => !mappedColumns.has(columnKey(column)))
 // The older parser preferred Last Event Date when both columns had values.
 // Report that projection without changing fingerprints for existing jobs.
 let omittedTransactionDates = 0
 const source: SourceBundle = {
  records: [], diagnostics: [],
  artifacts: [{ name: artifact, sha256: digest, size: bytes.length, original: { status: 'available', base64: bytes.toString('base64') } }],
 }
 let account = ''
 let rowCount = 0
 const groups = new Map<string, { agreement: Agreement; row: number; conflicted: boolean; recipients: Map<string, Recipient> }>()
 for (const { row, cells: fields } of rows(csv, columns)) {
  rowCount++
  if (Object.values(fields).every(value => !value.trim())) continue
  const cells = new Map(Object.entries(fields)
   .map(([field, value]) => [columnKey(field), value.trim()] as const)
   .filter(([field]) => mappedColumns.has(field)))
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
  if (cells.get('last event date') && cells.get('transaction date')) omittedTransactionDates++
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
 // A skipped agreement has no native target whose erasure could withdraw its data.
 const originalRetained = !source.diagnostics.some(d => d.code === 'AGREEMENT_ROW_SKIPPED' || d.code === 'AGREEMENT_CONFLICT')
 if (!originalRetained) source.artifacts[0].original = { status: 'unavailable', reason: 'not-supplied' }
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
    provider: ACROBAT_CSV_PROVIDER, account, sourceId: 'acrobat:' + record.sourceId,
    title: metadata.title, metadata, files: [],
   } satisfies AcrobatArchiveValue
   return { effects: [{ targetKind: 'archive', targetId: sha256(value.sourceId), value }] }
  },
 }
 return { source, mapping, digest, unmappedColumns, omittedTransactionDates, originalRetained }
}
