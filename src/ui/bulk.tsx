import { useEffect, useRef, useState, type FormEvent } from 'react'
import { request } from './types'
import { ErrorNotice, useAction } from './feedback'
import type { Template } from './templates'

interface Row { number: number; cells: Record<string, string>; valid: boolean; status: string; error?: string; envelopeId?: string }
interface RecipientColumn { key: string; kind: 'name' | 'email' | 'phone' | 'accessCode'; maxLength: number }
interface Batch { id: string; name: string; state: string; revision: number; rows: Row[]; recipientColumns: RecipientColumn[] }
interface Index { batches: { id: string; name: string; state: string }[]; lists: { id: string; name: string }[] }

const cellLabels = { name: 'name', email: 'email', phone: 'phone', accessCode: 'access code' }

function RecipientEditor({ row, columns, busy, onSave, onCancel }: {
  row: Row
  columns: RecipientColumn[]
  busy: boolean
  onSave: (cells: Record<string, string>) => void
  onCancel: () => void
}) {
  const edited = useRef(new Set<string>())

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const changes: [string, string][] = []
    for (const column of columns) {
      if (!edited.current.has(column.key)) continue
      const value = String(data.get(column.key) ?? '').trim()
      const original = column.kind === 'accessCode' ? '' : (row.cells[column.key] ?? '')
      if (value !== original) changes.push([column.key, value])
    }
    if (changes.length) onSave(Object.fromEntries(changes))
    else onCancel()
  }

  return <form className="iw-stack" style={{ flexBasis: '100%', minWidth: 0 }} aria-label={`Edit row ${row.number}`} onSubmit={save}>
    {columns.map((column, index) => {
      const role = column.key.slice(0, -(column.kind.length + 1))
      const isCode = column.kind === 'accessCode'
      return <label key={column.key}>
        Row {row.number} {role || 'recipient'} {cellLabels[column.kind]}
        <input name={column.key} type={isCode ? 'password' : 'text'}
          inputMode={column.kind === 'email' ? 'email' : column.kind === 'phone' ? 'tel' : undefined}
          autoComplete={isCode ? 'new-password' : 'off'} autoFocus={index === 0} maxLength={column.maxLength}
          defaultValue={isCode ? '' : (row.cells[column.key] ?? '')}
          onChange={() => edited.current.add(column.key)}
          placeholder={isCode && row.cells[column.key] ? 'Leave blank to keep the saved code' : undefined}
          disabled={busy} />
      </label>
    })}
    <div className="iw-actions">
      <button disabled={busy}>Save row {row.number}</button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

export function BulkSend({ templates, onOpen, canSend }: { templates: Template[]; canSend: boolean; onOpen: (id: string) => void }) {
  const [index, setIndex] = useState<Index>({ batches: [], lists: [] })
  const [batch, setBatch] = useState<Batch>()
  const [template, setTemplate] = useState('')
  const [name, setName] = useState('')
  const [list, setList] = useState('')
  const [listName, setListName] = useState('')
  const [eligible, setEligible] = useState(false)
  const [editingRow, setEditingRow] = useState<number>()
  const file = useRef<HTMLInputElement>(null)
  const action = useAction()

  const refresh = async () => setIndex(await request<Index>('/api/inkwell/bulk'))
  useEffect(() => { void action.run(refresh) }, [])

  function showBatch(next: Batch) {
    setBatch(next)
    setEligible(false)
    setEditingRow(undefined)
  }

  async function loadBatch(id: string) {
    showBatch(await request<Batch>(`/api/inkwell/bulk/${id}`))
  }

  async function preview() {
    const q = new URLSearchParams({ templateId: template, name, ...(list ? { listId: list } : {}) })
    const upload = file.current?.files?.[0]
    if (!list && !upload) throw Error('Choose a CSV or XLSX spreadsheet.')
    const response = await fetch('/api/inkwell/bulk?' + q, { method: 'POST', body: list ? '' : upload })
    const result = await response.json() as Batch & { error?: string }
    if (!response.ok) throw Error(result.error ?? 'Preview failed.')
    showBatch(result)
    await refresh()
  }

  async function process(current: Batch) {
    showBatch(current)
    while (current.state === 'approved' && current.rows.some(r => r.valid && r.status === 'ready')) {
      try {
        current = await request<Batch>(`/api/inkwell/bulk/${current.id}/process`, {})
      } catch (error) {
        const latest = await request<Batch>(`/api/inkwell/bulk/${current.id}`).catch(() => null)
        if (latest?.state !== 'held') throw error
        current = latest
      }
      setBatch(current)
    }
    await refresh()
  }

  const selected = templates.find(t => t.id === template)
  const editing = editingRow !== undefined
  return <section className="iw-panel iw-stack" aria-label="Bulk send">
    <h2>Bulk send</h2>
    {canSend ? <p>One envelope per spreadsheet row. Preview every row, fix recipient details, then approve the batch once.</p> : <p>Bulk sending requires a grant from an owner or admin.</p>}
    {canSend && <form className="iw-stack" onSubmit={e => { e.preventDefault(); void action.run(preview) }}>
      <label>Batch name<input required maxLength={100} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Bulk template<select aria-label="Bulk template" required value={template} onChange={e => setTemplate(e.target.value)}>
        <option value="">Choose a template</option>
        {templates.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
      </select></label>
      {selected && <p>Columns: {selected.roles.flatMap(r => {
        const prefix = selected.roles.length === 1 ? '' : r.role + '.'
        return [prefix + 'name', prefix + 'email', ...(r.accessCode ? [prefix + 'accessCode'] : []), ...(r.sms || r.providerAuth === 'voice' ? [prefix + 'phone'] : [])]
      }).join(', ')}. Add business field IDs for prefill values.</p>}
      <label>Saved recipient list<select aria-label="Saved recipient list" value={list} onChange={e => setList(e.target.value)}>
        <option value="">Upload a new spreadsheet</option>
        {index.lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select></label>
      {!list && <label>Bulk spreadsheet<input ref={file} type="file" accept=".csv,.xlsx" /></label>}
      <button className="iw-primary iw-fit" disabled={action.busy || editing}>Preview batch</button>
    </form>}
    <ErrorNotice error={action.error} />
    {action.busy && <p role="status">Processing batch…</p>}
    {batch && <section className="iw-stack" aria-label="Batch preview">
      <h3>{batch.name}</h3>
      <p role="status">{batch.rows.length} rows · {batch.rows.filter(r => !r.valid).length} invalid · {batch.rows.filter(r => r.envelopeId).length} prepared · {batch.state}</p>
      {batch.state === 'held' && <p>To send remaining rows, create and approve a new preview.</p>}
      <div className="iw-actions">
        <label>Recipient list name<input maxLength={100} value={listName} onChange={e => setListName(e.target.value)} /></label>
        <button disabled={action.busy || editing || !listName.trim()} onClick={() => void action.run(async () => {
          await request(`/api/inkwell/bulk/${batch.id}/save-list`, { name: listName })
          await refresh()
        })}>Save recipient list</button>
      </div>
      {canSend && batch.state === 'preview' && <>
        <label className="iw-check">
          <input type="checkbox" checked={eligible} disabled={action.busy || editing} onChange={e => setEligible(e.target.checked)} />
          I confirm eligibility and authorize every valid row in this batch.
        </label>
        <button className="iw-primary iw-fit" disabled={action.busy || editing || !eligible || !batch.rows.some(r => r.valid)}
          onClick={() => void action.run(async () => {
            const approved = await request<Batch>(`/api/inkwell/bulk/${batch.id}/approve`, { eligible: true, revision: batch.revision })
            await process(approved)
          })}>Approve batch once</button>
      </>}
      {canSend && batch.state === 'approved' && batch.rows.some(r => r.valid && r.status === 'ready') &&
        <button disabled={action.busy} onClick={() => void action.run(() => process(batch))}>Resume approved batch</button>}
      <button disabled={action.busy} className="iw-fit" onClick={() => void action.run(() => loadBatch(batch.id))}>Refresh row statuses</button>
      <ul className="iw-contact-results" aria-label="Batch rows">{batch.rows.map(row => (
        <li key={row.number} style={{ flexWrap: 'wrap', overflowWrap: 'anywhere' }}>
          <span>
            <strong>Row {row.number}</strong>
            <small>{batch.recipientColumns.filter(c => c.kind === 'name' || c.kind === 'email').map(c => row.cells[c.key]).filter(Boolean).join(' · ')}</small>
            <small>{row.error ?? row.status}</small>
          </span>
          {canSend && batch.state === 'preview' && !row.valid && editingRow !== row.number &&
            <button disabled={action.busy || editing} onClick={() => { setEligible(false); setEditingRow(row.number) }}>Edit row {row.number}</button>}
          {canSend && editingRow === row.number && <RecipientEditor row={row} columns={batch.recipientColumns} busy={action.busy}
            onCancel={() => setEditingRow(undefined)}
            onSave={cells => void action.run(async () => {
              const revised = await request<Batch>(`/api/inkwell/bulk/${batch.id}/correct-row`, { revision: batch.revision, row: row.number, cells })
              showBatch(revised)
            })} />}
          {row.envelopeId && <button onClick={() => onOpen(row.envelopeId!)}>Open row {row.number}</button>}
        </li>
      ))}</ul>
    </section>}
    {index.batches.length > 0 && <label>Earlier batches<select aria-label="Earlier batches" disabled={action.busy || editing}
      value={batch?.id ?? ''} onChange={e => { const key = e.target.value; if (key) void action.run(() => loadBatch(key)) }}>
      <option value="">Choose a batch</option>
      {index.batches.map(b => <option key={b.id} value={b.id}>{b.name} · {b.state}</option>)}
    </select></label>}
  </section>
}
