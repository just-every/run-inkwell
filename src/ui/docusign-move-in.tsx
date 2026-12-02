import { useState } from 'react'
import { ErrorNotice, useAction } from './feedback'
import { request } from './types'

type Preview = {
 previewId: string; fingerprint: string
 counts: { agreements: number }
 states: Record<string, number>
 items: { id: string; title: string; owner: string }[]
 unmapped: { sourceId: string; reason: string }[]
 omittedColumns: string[]
}

export function DocusignMoveIn() {
 const [file, setFile] = useState<File>()
 const [account, setAccount] = useState('')
 const [fallbackAdmin, setFallbackAdmin] = useState('')
 const [preview, setPreview] = useState<Preview>()
 const [approved, setApproved] = useState(false)
 const [complete, setComplete] = useState(false)
 const action = useAction()
 function reset() {
  setPreview(undefined)
  setApproved(false)
  setComplete(false)
  action.setError('')
 }
 return <section className="iw-panel iw-stack" aria-labelledby="docusign-move-in">
  <h2 id="docusign-move-in">Move in from Docusign</h2>
  <p>Upload an English (US), UTC Envelope Recipient Report CSV for one sender account. The report carries envelope and recipient history. Keep your signed PDFs and certificates separately.</p>
  <details>
   <summary>Prepare your Docusign report</summary>
   <p>Keep the default columns and add Sender Account ID, Sender Email, Recipient ID, and Recipient Email. Export up to 200 recipient rows per file.</p>
  </details>
  <form className="iw-stack" onSubmit={event => {
   event.preventDefault()
   if (!file) return
   reset()
   void action.run(async () => {
    if (file.size > 512_000) throw new Error('The report exceeds 512 KB. Use a narrower date range.')
    const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    setPreview(await request<Preview>('/api/inkwell/remote-import/docusign/preview', { csv, account, fallbackAdmin }))
   })
  }}>
   <label className="iw-file">Envelope Recipient Report CSV<input type="file" accept=".csv,text/csv" required disabled={action.busy} onChange={event => { setFile(event.target.files?.[0]); reset() }} /></label>
   <label>Docusign sender account ID<input value={account} maxLength={36} required disabled={action.busy} onChange={event => { setAccount(event.target.value); reset() }} /></label>
   <label>Docusign fallback administrator email<input type="email" value={fallbackAdmin} maxLength={254} required disabled={action.busy} onChange={event => { setFallbackAdmin(event.target.value); reset() }} /></label>
   <button className="iw-fit" disabled={action.busy || !file}>Preview Docusign report</button>
  </form>
  {preview && <div className="iw-callout iw-stack">
   <h3>Docusign report preview</h3>
   <p>{preview.counts.agreements} envelopes ready to import.</p>
   {Object.keys(preview.states).length > 0 && <p>{Object.entries(preview.states).map(([status, count]) => `${count} ${status}`).join(' · ')}</p>}
   {!!preview.items.length && <ul>{preview.items.map(item => <li key={item.id}>{item.title} · Owner: {item.owner}</li>)}</ul>}
   {!!preview.omittedColumns.length && <details open><summary>Columns with data that will be skipped</summary><ul>{preview.omittedColumns.map(column => <li key={column}>{column}</li>)}</ul></details>}
   {!!preview.unmapped.length && <details open><summary>Review notes ({preview.unmapped.length})</summary><ul>{preview.unmapped.map((issue, index) => <li key={index}>{issue.sourceId} · {issue.reason}</li>)}</ul></details>}
   {!!preview.items.length && <>
    <dl className="iw-hashes"><dt>Reviewed fingerprint</dt><dd>{preview.fingerprint}</dd></dl>
    {!complete && <>
     <label className="iw-check"><input type="checkbox" disabled={action.busy} checked={approved} onChange={event => setApproved(event.target.checked)} />I reviewed the owners, notes and fingerprint.</label>
     <button className="iw-primary iw-fit" disabled={!approved || action.busy} onClick={() => void action.run(async () => {
      await request('/api/inkwell/remote-import/apply', { previewId: preview.previewId, fingerprint: preview.fingerprint })
      setComplete(true)
      setApproved(false)
     })}>Import reviewed Docusign report</button>
    </>}
   </>}
  </div>}
  {complete && <p role="status">Import complete. Open Envelopes and choose Imported.</p>}
  <ErrorNotice error={action.error} />
 </section>
}
