import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type ImportMapping, type Json, type SourceBundle } from '../../modules/import-kit/src/d1/index'
import { csvRows } from '../bulk-sheet'
import { MAPPING, MAX_ARCHIVE_BYTES, type ArchiveFile } from './source'

export const PANDADOC_NAMESPACE = 'pandadoc-document-analytics-csv'
const artifact = 'pandadoc-document-analytics.csv'
const required = ['workspace', 'document name', 'document status', 'document url']
const dateFields = ['created', 'updated', 'approved', 'sent', 'viewed', 'completed', 'paid', 'expired', 'declined', 'removed'] as const
type DateField = typeof dateFields[number]
const fields = new Set([...required, 'user name', 'user email', 'template name', 'template folder', 'document recipients',
  'total', 'paid', 'total currency', 'time to sent (seconds)', 'time to view (seconds)', 'time to complete (seconds)',
  'viewed to completed (seconds)', 'status changed manually', 'signed in person', ...dateFields.map(field => `${field} date (utc+0)`)])

export type PandaDocReport = {
  documentId: string
  workspace: string
  status: string
  creatorName: string
  creatorEmail: string
  templateName: string
  recipients: string
  dates: Partial<Record<DateField, string>>
  report: Record<string, string>
}
export type PandaDocArchive = {
  provider: 'pandadoc'
  sourceId: string
  title: string
  completedAt?: string
  terminalAt?: string
  metadata: PandaDocReport
  files: ArchiveFile[]
}

function documentId(value: string): string | undefined {
  if (!value) return
  const url = URL.parse(value)
  if (!url || !['https://app.pandadoc.com', 'https://app.pandadoc.eu'].includes(url.origin) || url.username || url.password) return
  const path = url.hash.startsWith('#/') ? url.hash.slice(1).split('?')[0] : url.pathname
  return /^\/(?:a\/)?documents\/([A-Za-z0-9_-]{8,128})\/?$/.exec(path)?.[1]
}

/** The analytics columns are UTC. Validate calendar components before normalizing. */
function utcDate(value: string): string | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(value)
  const us = parts ? undefined : /^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/.exec(value)
  if (!parts && !us) return
  const [, year, month, day, rest] = parts ?? ['', us![3], us![1], us![2], us![4]]
  const time = /^(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(?:\s*(AM|PM))?)?(?:\s*(?:Z|UTC|\+00:?00))?$/i.exec(rest)
  if (!time) return
  const [, hour = '0', minute = '00', second = '00', fraction = '', meridiem] = time
  const hours = Number(hour)
  if (meridiem && (hours < 1 || hours > 12)) return
  const normalizedHour = meridiem ? hours % 12 + (meridiem.toUpperCase() === 'PM' ? 12 : 0) : hours
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const timestamp = Date.parse(`${date}T${String(normalizedHour).padStart(2, '0')}:${minute}:${second}${fraction}Z`)
  if (!Number.isFinite(timestamp)) return
  const iso = new Date(timestamp).toISOString()
  if (iso.startsWith(date)) return iso
}

export function readPandaDocCsv(input: unknown): { source: SourceBundle; mapping: ImportMapping; digest: string; unmappedColumns: string[] } {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Choose a PandaDoc Document Analytics CSV.')
  const bytes = Buffer.from(input)
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error('PandaDoc CSV is too large. Export a smaller date range.')
  const rows = csvRows(input.replace(/^\uFEFF/, ''), true)
  const names = rows.shift()?.map(header => header.trim()) ?? []
  const headers = names.map(header => header.toLowerCase())
  if (new Set(headers).size !== headers.length || !required.every(field => headers.includes(field))) {
    throw new Error('Use the full PandaDoc Document Analytics CSV with Workspace, Document name, Document status and Document URL columns.')
  }
  if (rows.length > 100) throw new Error('Import at most 100 PandaDoc rows at a time. Export a smaller date range.')
  const unmappedColumns = names.flatMap((name, index) =>
    !fields.has(headers[index]) && rows.some(row => row[index]?.trim()) ? [name || `Unnamed column ${index + 1}`] : [])

  const digest = sha256(bytes)
  const source: SourceBundle = { records: [], diagnostics: [], artifacts: [{ name: artifact, sha256: digest, size: bytes.length,
    original: { status: 'available', base64: bytes.toString('base64') } }] }
  const seen = new Map<string, string>()
  for (const [index, cells] of rows.entries()) {
    if (cells.every(cell => !cell.trim())) continue
    const location = { artifact, row: index + 2 }
    const report = Object.fromEntries(headers.flatMap((header, i) => fields.has(header) ? [[header, cells[i]?.trim() ?? '']] : []))
    const id = documentId(report['document url'])
    const title = report['document name']
    const workspace = report.workspace
    const status = report['document status']
    const rejection = cells.length !== headers.length ? 'The row has a different number of cells than the header.'
      : !id ? 'Document URL is missing or has no recognized PandaDoc document ID.'
      : !title || !workspace || !status ? 'Document name, workspace and status are required.' : ''
    const dates: PandaDocReport['dates'] = {}
    const warn = (code: string, message: string) => source.diagnostics.push({ severity: 'warning', code, message, location })
    if (!rejection) for (const field of dateFields) {
      const text = report[`${field} date (utc+0)`]
      if (!text) continue
      const date = utcDate(text)
      if (date) dates[field] = date
      else warn('PANDADOC_DATE', `Could not interpret the ${field} date as UTC. The original text was kept.`)
    }
    const statusKey = status.replace(/^document\./i, '').toLowerCase()
    const terminalAt = statusKey === 'paid' ? dates.paid ?? dates.completed : statusKey === 'expired' ? dates.expired
      : statusKey === 'declined' ? dates.declined : statusKey === 'removed' ? dates.removed
      : ['completed', 'waiting for payment'].includes(statusKey) ? dates.completed : undefined
    const value: PandaDocArchive | null = rejection || !id ? null : {
      provider: 'pandadoc', sourceId: `pandadoc:${id}`, title, files: [],
      ...(dates.completed ? { completedAt: dates.completed } : {}), ...(terminalAt ? { terminalAt } : {}),
      metadata: { documentId: id, workspace, status, creatorName: report['user name'] ?? '', creatorEmail: report['user email'] ?? '',
        templateName: report['template name'] ?? '', recipients: report['document recipients'] ?? '', dates, report },
    }
    const payload = { value, rejection } as unknown as Json
    const payloadHash = sha256(canonicalJson(payload))
    if (value) {
      const previous = seen.get(value.sourceId)
      if (previous && previous !== payloadHash) {
        warn('PANDADOC_CONFLICTING_ROW', 'Skipped a conflicting repeat of a document ID. The first valid row was kept.')
        continue
      }
      seen.set(value.sourceId, payloadHash)
    }
    source.records.push({ namespace: PANDADOC_NAMESPACE, kind: 'document', sourceId: value?.sourceId ?? `rejected:${location.row}:${payloadHash}`,
      payload, payloadHash, artifactHash: digest, location })
  }
  return { source, digest, unmappedColumns, mapping: { version: MAPPING, map(record) {
    const { value, rejection } = record.payload as unknown as { value: PandaDocArchive | null; rejection: string }
    return value ? { effects: [{ targetKind: 'archive', targetId: sha256(canonicalJson([PANDADOC_NAMESPACE, record.sourceId])), value: value as unknown as Json }] }
      : { effects: [], rejection }
  } } }
}
