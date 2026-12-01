import { useEffect, useState } from 'react'
import type { DocumentSuggestions, DetectedRecipient, FieldSuggestion } from '../inkwell/document-fields'
import type { Field } from './types'
import { command, request } from './types'
import { ErrorNotice, useAction } from './feedback'

const endpoint = '/api/inkwell/documents/suggestions'
type Policy = { enabled: boolean; healthcare: boolean }
export type SuggestionDocument = { file: File; key: string; pageStart: number; optional: boolean; visibleTo?: number[] }
type Target = { index: number; label: string; reviewIdentity: string; acceptsSignature: boolean; identityEmail?: string }

// Keep an explicit choice tied to the recipient the sender saw. A former row
// number can point to someone else after the recipient list is edited.
const chooseTarget = (value: string, targets: Target[]) =>
  value === '-1' ? '-1' : targets.find(target => String(target.index) === value)?.reviewIdentity ?? null

export function DetectionSettings({ healthcare }: { healthcare: boolean }) {
  const [enabled, setEnabled] = useState<boolean>()
  const action = useAction()
  useEffect(() => { void action.run(async () => setEnabled((await request<{ policy: Policy }>(endpoint)).policy.enabled)) }, [healthcare])
  return <section className="iw-panel iw-stack" aria-label="Local document suggestions">
    <h2>Local document suggestions</h2>
    <p>Inkwell looks for signing fields and named parties in PDFs inside this workspace. It checks the workspace contact book for matching names.</p>
    {healthcare && <p>This setting applies while the healthcare profile is enabled.</p>}
    {enabled !== undefined && <button type="button" className="iw-fit" disabled={action.busy} onClick={() => void action.run(async () => {
      const result = await command<{ policy: Policy }>('account.document_detection', { enabled: !enabled, healthcare })
      setEnabled(result.policy.enabled)
    })}>{enabled ? 'Turn off local suggestions' : 'Enable local suggestions'}</button>}
    {enabled !== undefined && <p role="status">Local suggestions {enabled ? 'enabled' : 'disabled'}.</p>}
    <ErrorNotice error={action.error} />
  </section>
}

export function DocumentSuggestionPanel({ documents, draftId, targets, recipientSlots, nextRecipient, busy, fieldSlots, onField, onRecipient }: {
  documents: SuggestionDocument[]; draftId?: string; targets: Target[]; recipientSlots: number; nextRecipient: number; busy: boolean; fieldSlots: number
  onField: (field: Field) => void
  onRecipient: (index: number, identity: { name: string; email: string }) => void
}) {
  const [policy, setPolicy] = useState<Policy>()
  const [key, setKey] = useState('')
  const selected = documents.find(document => document.key === key) ?? documents[0]
  useEffect(() => {
    let active = true
    void request<{ policy: Policy }>(endpoint).then(result => { if (active) setPolicy(result.policy) }).catch(() => {})
    return () => { active = false }
  }, [])
  if (!policy || !selected) return null
  return <fieldset className="iw-stack" disabled={busy}>
    <legend>Document suggestions</legend>
    {!policy.enabled ? <p className="iw-muted">An owner or admin can enable local document suggestions in Settings.</p> : <>
      <p className="iw-muted">Inkwell reads this PDF in your workspace and looks for signing fields and named parties. Review each suggestion before adding it to the draft.</p>
      {documents.length > 1 && <label>PDF to review<select value={selected.key} onChange={event => setKey(event.target.value)}>
        {documents.map(document => <option key={document.key} value={document.key}>{document.file.name}</option>)}
      </select></label>}
      <SuggestionReview key={selected.key} document={selected} draftId={draftId} targets={targets} recipientSlots={recipientSlots} nextRecipient={nextRecipient} fieldSlots={fieldSlots} onField={onField} onRecipient={onRecipient} />
    </>}
  </fieldset>
}

function SuggestionReview({ document, draftId, targets, recipientSlots, nextRecipient, fieldSlots, onField, onRecipient }: {
  document: SuggestionDocument; draftId?: string; targets: Target[]; recipientSlots: number; nextRecipient: number; fieldSlots: number
  onField: (field: Field) => void; onRecipient: (index: number, identity: { name: string; email: string }) => void
}) {
  const [report, setReport] = useState<{ source: File; suggestions: DocumentSuggestions }>()
  const [destinations, setDestinations] = useState<Record<number, { index: number; email: string }>>({})
  const [reviewedParties, setReviewedParties] = useState<number[]>([])
  const [reviewedFields, setReviewedFields] = useState<string[]>([])
  const action = useAction()
  const suggestions = report?.source === document.file ? report.suggestions : undefined
  async function run() {
    const response = await fetch(endpoint + (draftId ? '?draft=' + encodeURIComponent(draftId) : ''), {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/pdf' }, body: document.file,
    })
    if (!response.ok) {
      const result = await response.json().catch(() => null) as { error?: string } | null
      throw new Error(result?.error || 'Could not get document suggestions.')
    }
    const result = await response.json() as DocumentSuggestions
    setDestinations({})
    setReviewedParties([])
    setReviewedFields([])
    setReport({ source: document.file, suggestions: result })
  }
  if (!suggestions) return <>
    <button type="button" className="iw-fit" disabled={action.busy} onClick={() => void action.run(run)}>{action.busy ? 'Finding suggestions…' : 'Suggest fields and recipients'}</button>
    <ErrorNotice error={action.error} />
  </>
  const recipients = suggestions.recipients.filter(recipient => !reviewedParties.includes(recipient.party))
  const fields = suggestions.fields.filter(({ field }) => !reviewedFields.includes(field.id))
  const removeRecipient = (party: number) => setReviewedParties(current => [...current, party])
  const removeField = (id: string) => setReviewedFields(current => [...current, id])
  return <div className="iw-stack">
    <p role="status">{fields.length || recipients.length
      ? `${fields.length} field and ${recipients.length} recipient suggestions to review.`
      : 'No suggestions to review.'}</p>
    {recipients.map(recipient => <SuggestedRecipient key={recipient.party} recipient={recipient} targets={targets} recipientSlots={recipientSlots}
      onReject={() => removeRecipient(recipient.party)} onAccept={(index, identity) => {
        onRecipient(index, identity)
        const destination = index === -1 ? nextRecipient : index
        setDestinations(current => ({ ...current, [recipient.party]: { index: destination, email: identity.email } }))
        removeRecipient(recipient.party)
      }} />)}
    {fields.map(suggestion => {
      const party = suggestion.field.signer
      const recipient = suggestions.recipients.find(item => item.party === party)
      const eligible = targets.filter(target => (!document.visibleTo || document.visibleTo.includes(target.index)) &&
        (target.acceptsSignature || !['signature', 'initials'].includes(suggestion.field.type)))
      const destination = destinations[party]
      const confirmed = destination && eligible.find(target => target.index === destination.index && target.identityEmail === destination.email)
      const matching = recipient?.email ? eligible.filter(target => target.identityEmail === recipient.email) : []
      const preferred = confirmed?.index ?? (matching.length === 1 ? matching[0].index : undefined)
      return <SuggestedField key={suggestion.field.id} suggestion={suggestion} size={suggestions.pageSizes[suggestion.field.page]}
        pageStart={document.pageStart} targets={eligible} preferred={eligible.some(target => target.index === preferred) ? preferred : undefined}
        party={recipient?.role ?? `Party ${party + 1}`}
        disabled={fieldSlots <= 0}
        onReject={() => removeField(suggestion.field.id)} onAccept={field => {
          onField({ ...field, page: field.page + document.pageStart, ...(document.optional ? { required: false } : {}) })
          removeField(suggestion.field.id)
        }} />
    })}
    <button type="button" className="iw-fit" onClick={() => setReport(undefined)}>Clear suggestions</button>
  </div>
}

function SuggestedRecipient({ recipient, targets, recipientSlots, onAccept, onReject }: {
  recipient: DetectedRecipient; targets: Target[]; recipientSlots: number
  onAccept: (index: number, identity: { name: string; email: string }) => void; onReject: () => void
}) {
  const [name, setName] = useState(recipient.name), [email, setEmail] = useState(recipient.email)
  const address = email.trim().toLowerCase()
  const matching = targets.filter(item => address && item.identityEmail === address)
  const eligible = matching.length ? matching : targets.filter(item => item.identityEmail === '')
  const [choice, setChoice] = useState<string | null>()
  const preferred = matching.length === 1 ? matching[0].index : eligible.find(item => item.index === recipient.party)?.index
  const canAdd = recipientSlots > 0 && matching.length === 0
  const target = choice === undefined ? preferred : choice === '-1' && canAdd ? -1
    : eligible.find(item => item.reviewIdentity === choice)?.index
  const valid = (target === -1 && canAdd || eligible.some(item => item.index === target)) && name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
  return <fieldset className="iw-stack">
    <legend>{recipient.role} recipient · page {recipient.page + 1} · {recipient.confidence} confidence</legend>
    <div className="iw-two">
      <label>Suggested name<input value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
      <label>Suggested email<input inputMode="email" value={email} maxLength={254} onChange={event => setEmail(event.target.value)} /></label>
    </div>
    <label>Use for<select value={target ?? ''} onChange={event => setChoice(chooseTarget(event.target.value, eligible))}>
      <option value="">Choose a recipient</option>
      {eligible.map(item => <option key={item.index} value={item.index}>{item.label}</option>)}
      {canAdd && <option value="-1">Add another recipient</option>}
    </select></label>
    <div className="iw-actions">
      <button type="button" disabled={!valid} onClick={() => typeof target === 'number' && onAccept(target, { name: name.trim(), email: address })}>Use recipient</button>
      <button type="button" onClick={onReject}>Reject recipient</button>
    </div>
  </fieldset>
}

const measurements = ['x', 'y', 'width', 'height'] as const
const measurementLabels = { x: 'Left', y: 'Top', width: 'Width', height: 'Height' }
function SuggestedField({ suggestion, size, pageStart, targets, preferred, party, disabled, onAccept, onReject }: {
  suggestion: FieldSuggestion; size: { width: number; height: number }; pageStart: number; targets: Target[]; preferred?: number; party: string; disabled: boolean
  onAccept: (field: Field) => void; onReject: () => void
}) {
  const { field, confidence } = suggestion
  const [label, setLabel] = useState(field.label)
  const [choice, setChoice] = useState<string | null>()
  const signer = choice === undefined ? preferred : targets.find(target => target.reviewIdentity === choice)?.index
  const factors = { x: size.width, y: size.height, width: size.width, height: size.height }
  const [edits, setEdits] = useState<Partial<Record<typeof measurements[number], string>>>({})
  const position = (axis: typeof measurements[number]) => {
    const edit = edits[axis]?.trim()
    return edit === undefined ? field[axis] : edit ? Number(edit) / factors[axis] : NaN
  }
  const x = position('x'), y = position('y'), width = position('width'), height = position('height')
  const valid = x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1.000001 && y + height <= 1.000001
  return <fieldset className="iw-stack" aria-label={field.label + ' suggestion'}>
    <legend>{field.label} · {party} · page {pageStart + field.page + 1} · {confidence} confidence</legend>
    <div className="iw-two">
      <label>Field label<input value={label} maxLength={100} onChange={event => setLabel(event.target.value)} /></label>
      <label>Assign to<select value={signer ?? ''} onChange={event => setChoice(chooseTarget(event.target.value, targets))}>
        <option value="">Choose a recipient</option>
        {targets.map(target => <option key={target.index} value={target.index}>{target.label}</option>)}
      </select></label>
    </div>
    <details><summary>Position on page (points)</summary><div className="iw-two">
      {measurements.map(axis => <label key={axis}>{measurementLabels[axis]}<input inputMode="decimal" value={edits[axis] ?? (field[axis] * factors[axis]).toFixed(1)} onChange={event => setEdits(current => ({ ...current, [axis]: event.target.value }))} /></label>)}
    </div></details>
    {!valid && <p className="iw-muted">Keep the field inside the page.</p>}
    <div className="iw-actions">
      <button type="button" disabled={disabled || !valid || !label.trim() || !targets.some(target => target.index === signer)} onClick={() => {
        if (typeof signer === 'number') onAccept({ ...field, id: crypto.randomUUID(), label: label.trim(), signer, x, y, width, height })
      }}>Accept field</button>
      <button type="button" onClick={onReject}>Reject field</button>
    </div>
  </fieldset>
}
