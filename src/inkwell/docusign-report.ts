import { csvRows } from './bulk-sheet'
import { canonical, insist, Refusal, text } from './model'

export const DOCUSIGN_REPORT_BYTES = 512_000
export const DOCUSIGN_REPORT_ROWS = 200

const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const email = /^[^\s@]+@[^\s@]+$/
const columns = [
 'Envelope ID', 'Subject', 'Status', 'Sender Name', 'Sender Email', 'Sender Account ID',
 'Recipient ID', 'Recipient Name', 'Recipient Email', 'Routing Order', 'Action',
 'Sent On', 'Completed On',
]
const terminalStatuses = ['completed', 'declined', 'voided']

interface ReportRow { number: number; cells: string[] }
interface ReportRecipient {
 id: string; name: string; email: string; order: number
 action: string; type: string; signedAt?: string; declinedAt?: string
}
export interface DocusignReportSource {
 provider: 'docusign'; format: 'envelope-recipient-report'; account: string; id: string
 status: string; ownerEmail: string; senderName: string; importedAt: string
 sentAt?: string; terminalAt?: string; basis?: string; reason: string
 recipients: ReportRecipient[]
}
export interface DocusignReportIssue { sourceId: string; reason: string }

/** Use UTC for timestamps without a zone. Reject ambiguous formats and impossible calendar dates. */
function reportDate(value: string, label: string) {
 if (!value) return undefined
 const iso = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d)(\.\d{1,3})?)?\s*(Z|UTC|[+-]\d\d:\d\d)?$/i.exec(value)
 const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2}):(\d\d)(?::(\d\d))?\s*(AM|PM)?\s*(Z|UTC|[+-]\d\d:\d\d)?$/i.exec(value)
 insist(iso || us, label + ' must use the English (US) or ISO report date and time.')
 const [, year, month, day, hours, minutes, seconds = '00', fraction = '', zone = 'Z'] = iso ??
  ['', us![3], us![1], us![2], us![4], us![5], us![6], '', us![8]]
 const period = us?.[7]?.toUpperCase()
 const hour = Number(hours)
 insist(!period || (hour >= 1 && hour <= 12), label + ' has an invalid hour.')
 const h = period ? hour % 12 + (period === 'PM' ? 12 : 0) : hour
 const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
 const time = [String(h).padStart(2, '0'), minutes, seconds].join(':') + fraction
 const local = new Date(date + 'T' + time + 'Z')
 const instant = new Date(date + 'T' + time + (/^(Z|UTC)$/i.test(zone) ? 'Z' : zone))
 insist(h < 24 && Number.isFinite(instant.getTime()) && Number.isFinite(local.getTime()) &&
  local.toISOString().slice(0, 10) === date, label + ' has an invalid date or time.')
 return instant.toISOString()
}

export function readDocusignReport(input: Record<string, unknown>, importedAt: string) {
 const account = text(input.account, 'the Docusign sender account ID', 36).toLowerCase()
 insist(guid.test(account) || /^\d+$/.test(account), 'Provide a Docusign sender account ID.')
 const csv = input.csv
 insist(typeof csv === 'string' && csv.trim(), 'Choose a Docusign Envelope Recipient Report CSV.')
 insist(new TextEncoder().encode(csv).length <= DOCUSIGN_REPORT_BYTES,
  'Upload an Envelope Recipient Report CSV of at most 512 KB.', 413)
 const [header, ...rows] = csvRows(csv.replace(/^\uFEFF/, ''), true)
 insist(header, 'The CSV is empty.')
 const headers = header.map(name => name.trim())
 insist(new Set(headers).size === headers.length, 'CSV column names must be unique.')
 const missing = columns.filter(name => !headers.includes(name))
 insist(!missing.length, 'Add these Docusign report columns: ' + missing.join(', ') + '.')
 const data = rows.map((cells, index) => ({ cells, number: index + 2 })).filter(row => row.cells.some(cell => cell.trim()))
 insist(data.length > 0 && data.length <= DOCUSIGN_REPORT_ROWS,
  'Upload a report with 1–200 recipient rows. Use a narrower date range for a larger report.')
 const indexes = new Map(headers.map((name, index) => [name, index]))
 function cell(row: ReportRow, column: string) { return (row.cells[indexes.get(column)!] ?? '').trim() }
 function optionalText(value: string, column: string, max: number) {
  return value && text(value, 'a valid ' + column, max)
 }
 const groups = new Map<string, ReportRow[]>()
 const unmapped: DocusignReportIssue[] = []
 for (const row of data) {
  const location = 'CSV record ' + row.number
  insist(row.cells.length === headers.length, location + ' has a different number of columns than the header.')
  const sourceAccount = cell(row, 'Sender Account ID').toLowerCase()
  insist(!sourceAccount || sourceAccount === account, location + ' belongs to a different Docusign sender account.')
  const id = cell(row, 'Envelope ID').toLowerCase()
  if (!guid.test(id)) {
   unmapped.push({ sourceId: location, reason: 'Missing or invalid Envelope ID.' })
   continue
  }
  const group = groups.get(id) ?? []
  group.push(row)
  groups.set(id, group)
 }
 const records: { title: string; source: DocusignReportSource }[] = []
 for (const [id, group] of groups) {
  const locations = 'CSV records ' + group.map(row => row.number).join(', ')
  function common(column: string, normalize = (value: string) => value) {
   const values = new Set(group.map(row => cell(row, column)).filter(Boolean).map(normalize))
   insist(values.size <= 1, 'Conflicting ' + column + ' for the same envelope.')
   return values.values().next().value ?? ''
  }
  try {
   insist(common('Sender Account ID', value => value.toLowerCase()), 'Missing Sender Account ID for the envelope.')
   const status = common('Status', value => value.toLowerCase())
   insist(terminalStatuses.includes(status), status ? 'Skipped source status ' + status.slice(0, 80) + '. Only completed, declined and voided envelopes are imported.' : 'Missing envelope Status.')
   const ownerEmail = common('Sender Email', value => value.toLowerCase())
   insist(!ownerEmail || (ownerEmail.length <= 254 && email.test(ownerEmail)), 'Invalid Sender Email.')
   const title = text(common('Subject') || 'Docusign envelope ' + id, 'a valid Subject', 500)
   const recipients = new Map<string, ReportRecipient>()
   for (const row of group) {
    const recipientId = text(cell(row, 'Recipient ID'), 'a Recipient ID in record ' + row.number, 128)
    const orderText = cell(row, 'Routing Order')
    const order = Number(orderText)
    const address = cell(row, 'Recipient Email').toLowerCase()
    insist(/^\d+$/.test(orderText) && Number.isSafeInteger(order) && order > 0, 'Invalid Routing Order in record ' + row.number + '.')
    insist(!address || (address.length <= 254 && email.test(address)), 'Invalid Recipient Email in record ' + row.number + '.')
    const recipient = {
     id: recipientId, name: optionalText(cell(row, 'Recipient Name'), 'Recipient Name', 500), email: address, order,
     action: optionalText(cell(row, 'Action'), 'Action', 100),
     type: optionalText(cell(row, 'Recipient Type'), 'Recipient Type', 100),
     signedAt: reportDate(cell(row, 'Sign Date'), 'Sign Date in record ' + row.number),
     declinedAt: reportDate(cell(row, 'Declined Date'), 'Declined Date in record ' + row.number),
    }
    const previous = recipients.get(recipientId)
    insist(!previous || canonical(previous) === canonical(recipient), 'Conflicting data for a repeated Recipient ID.')
    if (previous) unmapped.push({ sourceId: 'CSV record ' + row.number, reason: 'Duplicate recipient row skipped.' })
    else recipients.set(recipientId, recipient)
   }
   const sentAt = common('Sent On', value => reportDate(value, 'Sent On')!)
   const terminalAt = status === 'completed'
    ? common('Completed On', value => reportDate(value, 'Completed On')!)
    : (status === 'declined' ? [...recipients.values()].map(r => r.declinedAt ?? '').sort().find(Boolean) : undefined)
       || common('Status Changed Date', value => reportDate(value, 'Status Changed Date')!)
   const reason = status === 'voided' ? common('Envelope Voided Reason') :
    status === 'declined' ? [...new Set(group.map(row => cell(row, 'Declined Reason')).filter(Boolean))].join(' · ') : ''
   const source: DocusignReportSource = {
    provider: 'docusign', format: 'envelope-recipient-report', account, id, status, ownerEmail,
    senderName: optionalText(common('Sender Name'), 'Sender Name', 500),
    importedAt, sentAt: sentAt || undefined, terminalAt: terminalAt || undefined,
    ...(!terminalAt ? { basis: 'terminal time not in the source' } : {}),
    reason: optionalText(reason, 'decline or void reason', 4000),
    recipients: [...recipients.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
   }
   records.push({ title, source })
  } catch (error) {
   if (!(error instanceof Refusal)) throw error
   unmapped.push({ sourceId: id, reason: locations + '. ' + error.message })
  }
 }
 return { account, records, unmapped }
}
