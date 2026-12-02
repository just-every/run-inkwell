import { useState } from 'react'
import type { PandaDocReport } from '../inkwell/imports/pandadoc-csv'
import { ErrorNotice, useAction } from './feedback'
import { dateTime, request } from './types'

type Preview = {
  fingerprint: string
  counts: { mapped: number; duplicates: number; rejected: number }
  diagnostics: { code: string; message: string; location?: { row?: number } }[]
  unmappedColumns: string[]
}

export function PandaDocMoveIn({ refresh }: { refresh: () => Promise<void> }) {
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [approved, setApproved] = useState(false)
  const action = useAction()
  return <section className="iw-panel iw-stack" aria-labelledby="pandadoc-move-in">
    <h2 id="pandadoc-move-in">Move in from PandaDoc</h2>
    <p>Upload the full CSV from PandaDoc Reports → Data analytics. It contains document history and recipient details.</p>
    <label className="iw-file">PandaDoc Document Analytics CSV
      <input type="file" accept="text/csv,.csv" disabled={action.busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        setCsv(''); setPreview(undefined); setApproved(false)
        if (file) void action.run(async () => {
          if (file.size > 750000) throw new Error('This CSV exceeds the 750,000-byte import limit. Export a smaller date range.')
          const bytes = await file.arrayBuffer()
          try { setCsv(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) }
          catch { throw new Error('Upload the original PandaDoc CSV in UTF-8.') }
        })
      }} />
    </label>
    <button className="iw-fit" disabled={!csv || action.busy} onClick={() => void action.run(async () => {
      setApproved(false); setPreview(undefined)
      setPreview(await request<Preview>('/api/inkwell/import/pandadoc/preview', { csv }))
    })}>Preview PandaDoc CSV</button>
    {preview && <div className="iw-callout iw-stack" aria-live="polite">
      <p>{preview.counts.mapped} eligible · {preview.counts.duplicates} duplicate · {preview.counts.rejected} rejected</p>
      <dl className="iw-hashes"><dt>CSV fingerprint</dt><dd>{preview.fingerprint}</dd></dl>
      {preview.unmappedColumns.length > 0 && <p>Columns kept only in the original CSV: {preview.unmappedColumns.join(', ')}.</p>}
      {preview.diagnostics.length > 0 && <ul>{preview.diagnostics.map((diagnostic, i) => <li key={i}>
        {diagnostic.location?.row ? `Row ${diagnostic.location.row} · ` : ''}{diagnostic.message}
      </li>)}</ul>}
      {preview.counts.mapped > 0 && <>
        <label className="iw-check"><input type="checkbox" checked={approved} disabled={action.busy}
          onChange={event => setApproved(event.currentTarget.checked)} />I reviewed this CSV and its fingerprint.</label>
        <button className="iw-primary iw-fit" disabled={!approved || action.busy} onClick={() => void action.run(async () => {
          await request('/api/inkwell/import/pandadoc/apply', { csv, fingerprint: preview.fingerprint })
          setApproved(false); await refresh()
        })}>Import reviewed PandaDoc CSV</button>
      </>}
    </div>}
    <ErrorNotice error={action.error} />
  </section>
}

export function PandaDocHistory({ document }: { document: PandaDocReport }) {
  return <>
    <p>PandaDoc · {document.workspace} · {document.status}</p>
    <details><summary>Document history</summary>
      <dl className="iw-hashes">
        <dt>Document ID</dt><dd>{document.documentId}</dd>
        {(document.creatorName || document.creatorEmail) && <><dt>Creator</dt><dd>{[document.creatorName, document.creatorEmail].filter(Boolean).join(' · ')}</dd></>}
        {document.templateName && <><dt>Template</dt><dd>{document.templateName}</dd></>}
        {document.recipients && <><dt>Recipients as reported</dt><dd>{document.recipients}</dd></>}
        {Object.entries(document.dates).map(([kind, date]) => <div key={kind}>
          <dt>{kind[0].toUpperCase() + kind.slice(1)}</dt><dd>{dateTime(date)}</dd>
        </div>)}
      </dl>
    </details>
    <details><summary>Source CSV fields</summary>
      <dl className="iw-hashes">
        {Object.entries(document.report).filter(([, value]) => value).map(([field, value]) => <div key={field}>
          <dt>{field[0].toUpperCase() + field.slice(1)}</dt><dd>{value}</dd>
        </div>)}
      </dl>
    </details>
  </>
}
