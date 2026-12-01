import { useState } from 'react'
import { ErrorNotice, useAction } from './feedback'
import { dateTime, request } from './types'

type Preview = {
 fingerprint: string
 counts: { mapped: number }
 diagnostics: { code: string; message: string }[]
 unmappedColumns: string[]
 omittedTransactionDates: number
 originalRetained: boolean
}

export function AcrobatCsvMoveIn({ refresh }: { refresh: () => Promise<void> }) {
 const [file, setFile] = useState<{ name: string; csv: string }>()
 const [preview, setPreview] = useState<Preview>()
 const [approved, setApproved] = useState(false)
 const action = useAction()

 return <section className="iw-panel iw-stack">
  <div><h2>Move in from Adobe Acrobat Sign</h2><p>Import agreement and recipient history from a downloaded Agreements CSV.</p></div>
  <label className="iw-file">Adobe Acrobat Sign Agreements CSV<input type="file" accept=".csv,text/csv" disabled={action.busy} onChange={event => {
   const selected = event.target.files?.[0]
   setFile(undefined)
   setPreview(undefined)
   setApproved(false)
   if (selected) void action.run(async () => {
    if (selected.size > 750000) throw new Error('Use Adobe’s date filters to download exports of at most 750,000 bytes each.')
    const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await selected.arrayBuffer())
    setFile({ name: selected.name, csv })
   })
  }} /></label>
  <button className="iw-fit" disabled={!file || action.busy} onClick={() => void action.run(async () => {
   setApproved(false)
   setPreview(undefined)
   setPreview(await request<Preview>('/api/inkwell/import/acrobat/preview', { csv: file!.csv }))
  })}>Preview Agreements CSV</button>
  {file && preview && <div className="iw-callout iw-stack">
   <h3>{file.name}</h3>
   <p>Agreements eligible for import: {preview.counts.mapped}</p>
   <dl className="iw-hashes"><dt>CSV fingerprint</dt><dd>{preview.fingerprint}</dd></dl>
   {preview.unmappedColumns.length > 0 && <p>Columns kept only in the original CSV: {preview.unmappedColumns.join(', ')}.</p>}
   {preview.omittedTransactionDates > 0 && <p>Last Event Date takes precedence over Transaction date in {preview.omittedTransactionDates} rows. Both values are kept in the original CSV.</p>}
   {!preview.originalRetained && <p>Keep your CSV. Inkwell imports eligible agreements and leaves the original file with you when agreement rows are skipped.</p>}
   {preview.diagnostics.length > 0 && <ul>{preview.diagnostics.filter(entry => entry.code !== 'ORIGINAL_UNAVAILABLE').map((entry, index) => <li key={index}>{entry.message}</li>)}</ul>}
   <label className="iw-check"><input type="checkbox" checked={approved} disabled={!preview.counts.mapped || action.busy} onChange={event => setApproved(event.target.checked)} />I reviewed this CSV and its fingerprint.</label>
   <button className="iw-primary iw-fit" disabled={!approved || action.busy} onClick={() => void action.run(async () => {
    await request('/api/inkwell/import/acrobat/apply', { csv: file.csv, fingerprint: preview.fingerprint })
    setApproved(false)
    setPreview(undefined)
    await refresh()
   })}>Import reviewed Agreements CSV</button>
  </div>}
  <ErrorNotice error={action.error} />
 </section>
}

export type AcrobatAgreement = {
 status: string; senderEmail: string; createdAt: string; lastEventAt: string
 recipients: { email: string; name: string }[]
}

export function AcrobatAgreementHistory({ agreement, retentionBasis, recordId }: {
 agreement: AcrobatAgreement
 retentionBasis?: { at: string; label: string } | null
 recordId: string
}) {
 return <details>
  <summary>Adobe agreement details</summary>
  <dl><dt>Sender email</dt><dd>{agreement.senderEmail}</dd>
   <dt>Created</dt><dd>{dateTime(agreement.createdAt)}</dd>
   {agreement.lastEventAt && <><dt>Reported event date</dt><dd>{dateTime(agreement.lastEventAt)}</dd></>}
   {retentionBasis && <><dt>Retention basis</dt><dd>{dateTime(retentionBasis.at)} ({retentionBasis.label})</dd></>}
   <dt>Inkwell record ID</dt><dd className="iw-mono">{recordId}</dd>
  </dl>
  <h4>Recipients</h4>
  {agreement.recipients.length ? <ul>{agreement.recipients.map((recipient, index) => <li key={index}>{recipient.name ? `${recipient.name} · ` : ''}{recipient.email}</li>)}</ul> : <p>No recipients in the CSV.</p>}
 </details>
}
