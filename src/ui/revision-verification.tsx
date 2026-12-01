import { useState } from 'react'
import type { RevisionPin } from '../inkwell/approved-revision'
import { ErrorNotice, useAction } from './feedback'
import { command, request, type Envelope } from './types'

type Choice = {
  id: string
  title: string
  version?: number
  documents?: unknown[]
  supplements?: unknown[]
  roles: { role: string; action?: string; includeWhen?: unknown; witnesses?: unknown; unresolvedIdentity?: boolean; linkOnly?: boolean }[]
}

export function RevisionVerification({ envelope, editable, refresh }: {
  envelope: Envelope; editable: boolean; refresh: () => Promise<void>
}) {
  const action = useAction()
  const [choices, setChoices] = useState<Choice[]>()
  const [selected, setSelected] = useState('')
  const [entity, setEntity] = useState('')
  const [recipients, setRecipients] = useState<{ name: string; email: string }[]>([])
  const [draftVersion, setDraftVersion] = useState(envelope.version)
  const [confirmed, setConfirmed] = useState(false)
  const template = choices?.find(choice => choice.id === selected)
  const pin = envelope.events.findLast(event => event.action === 'envelope.revision_pinned')?.detail as RevisionPin | undefined
  const hold = envelope.events.find(event => event.action === 'envelope.handoff_held')
  const verified = envelope.events.some(event => event.action === 'envelope.revision_verified')
  const canPin = editable && !envelope.testMode && !envelope.documents && !envelope.supplements?.length && !envelope.freeForm && !envelope.allowPaper

  async function showForm() {
    const { templates } = await request<{ templates: Choice[] }>('/api/inkwell/templates')
    setChoices(templates.filter(choice => !choice.documents && !choice.supplements?.length && choice.roles.every(role =>
      (!role.action || role.action === 'signer') && !role.includeWhen && !role.witnesses && !role.unresolvedIdentity && !role.linkOnly)))
    setDraftVersion(envelope.version)
    setSelected('')
    setEntity(pin?.entity ?? '')
    setConfirmed(false)
  }

  if (!pin && !canPin) return null

  return <section className="iw-stack" aria-label="Revision verification">
    {pin && <div className="iw-callout">
      <h3>Approved revision and signers</h3>
      <p>{pin.template.title} · version {pin.template.version} · {pin.entity}</p>
      <ul>{pin.roster.map(({ capacity, name, email }, index) => <li key={index}>{capacity} · {name ? `${name} · ` : ''}{email}</li>)}</ul>
      {verified && <p role="status">Revision and signers verified at completion.</p>}
      {hold && <p role="status"><strong>Handoff held.</strong> {String(hold.detail?.reason ?? '')}</p>}
    </div>}
    {canPin && !choices && <button className="iw-fit" disabled={action.busy} onClick={() => void action.run(showForm)}>
      {pin ? 'Update approved revision and signers' : 'Pin approved revision and signers'}
    </button>}
    {canPin && choices && <form className="iw-stack iw-callout" onSubmit={event => {
      event.preventDefault()
      if (!template) return
      void action.run(async () => {
        await command('envelope.pin_revision', { id: envelope.id, version: draftVersion, templateId: template.id,
          templateVersion: template.version ?? 1, entity, recipients, confirmed })
        setChoices(undefined)
        await refresh()
      })
    }}>
      {choices.length ? <>
        <label>Published template revision<select required value={selected} onChange={event => {
          const choice = choices.find(item => item.id === event.target.value)
          setSelected(event.target.value)
          setRecipients(choice?.roles.map((_, index) => {
            const signer = envelope.signers[index]
            return { name: signer?.name ?? '', email: signer?.email ?? '' }
          }) ?? [])
          setConfirmed(false)
        }}><option value="">Choose a template revision</option>
          {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.title} · version {choice.version ?? 1}</option>)}
        </select></label>
        {template && <>
          <label>Legal entity<input required maxLength={160} value={entity} onChange={event => { setEntity(event.target.value); setConfirmed(false) }} /></label>
          {template.roles.map((role, index) => <fieldset className="iw-stack" key={index}>
            <legend>{role.role}</legend>
            <label>Approved name for {role.role}<input required maxLength={120} value={recipients[index].name} onChange={event => {
              setRecipients(current => current.map((person, place) => place === index ? { ...person, name: event.target.value } : person))
              setConfirmed(false)
            }} /></label>
            <label>Approved email for {role.role}<input type="email" required maxLength={254} value={recipients[index].email} onChange={event => {
              setRecipients(current => current.map((person, place) => place === index ? { ...person, email: event.target.value } : person))
              setConfirmed(false)
            }} /></label>
          </fieldset>)}
          <label className="iw-check"><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />These signers are authorized to act for this entity in the listed capacities.</label>
          <button className="iw-primary iw-fit" disabled={action.busy || !confirmed}>Pin revision and roster</button>
        </>}
      </> : <p>No published templates with a single PDF and a fixed roster of individual signers are available.</p>}
      <button type="button" className="iw-fit" disabled={action.busy} onClick={() => { setChoices(undefined); action.setError('') }}>Cancel</button>
    </form>}
    <ErrorNotice error={action.error} />
  </section>
}
