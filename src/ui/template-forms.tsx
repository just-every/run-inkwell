import { useEffect, useRef, useState, type FormEvent } from 'react'
import { publicFormRoles, unsupportedFormRole } from '../inkwell/form-roles'
import { ErrorNotice, useAction } from './feedback'
import type { Template } from './templates'
import { request, shortDay } from './types'

export type SigningForm = {
  id: string
  title: string
  templateVersion: number
  publicUrl: string
  qrUrl: string
  embedSnippet: string
  expiresAt: string
  disabledAt: string | null
  suspendedAt: string | null
}

const limits = [
  { name: 'totalLimit', label: 'Total submissions', value: 100, max: 10_000 },
  { name: 'dailyLimit', label: 'Daily submissions (UTC)', value: 50, max: 10_000 },
  { name: 'expiryDays', label: 'Link expiry in days', value: 90, max: 365 },
] as const

export function PublishSigningForm({ template, onCancel, onPublished }: { template: Template; onCancel: () => void; onPublished: (form: SigningForm) => void }) {
  const [visitor, setVisitor] = useState('')
  const [recipients, setRecipients] = useState(() => template.roles.map(() => ({ name: '', email: '' })))
  const lastRequest = useRef<{ definition: string; commandId: string }>(null)
  const action = useAction()
  const roles = template.roles.map((role, index) => ({ ...role, index }))
  const publicRoles = publicFormRoles(template.roles)
  const unsupported = unsupportedFormRole(template.roles)
  const version = template.version ?? 1

  function updateRecipient(index: number, field: 'name' | 'email', value: string) {
    setRecipients(current => current.map((recipient, i) => i === index ? { ...recipient, [field]: value } : recipient))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const publicRole = Number(visitor)
    const input = {
      templateId: template.id,
      templateVersion: version,
      title: String(values.get('title')).trim(),
      publicRole,
      fixedRecipients: recipients.map(({ name, email }, i) => i === publicRole ? null : { name: name.trim(), email: email.trim() }),
      ...Object.fromEntries(limits.map(({ name }) => [name, Number(values.get(name))])),
    }
    const definition = JSON.stringify(input)
    if (lastRequest.current?.definition !== definition) lastRequest.current = { definition, commandId: crypto.randomUUID() }
    const { commandId } = lastRequest.current
    void action.run(async () => {
      const { form } = await request<{ form: SigningForm }>('/api/inkwell/forms', { ...input, commandId })
      onPublished(form)
    })
  }

  return <section className="iw-panel iw-stack" aria-label="Publish signing form">
    <div className="iw-section-head">
      <div><h2>Publish a signing form</h2><p>{template.title} · Version {version}</p></div>
      <button type="button" onClick={onCancel} disabled={action.busy}>Cancel</button>
    </div>
    <p>Visitors verify their email and fill one role. The document, other recipients and signing order are fixed when you publish. Your web-form sending policy controls when submissions are sent.</p>
    {unsupported ? <p>The {unsupported.role} role requires an access code, phone verification or delegated recipient changes. Choose a template with roles you can assign by name and email.</p> : publicRoles.length === 0 ? <p>The first routing step needs an unconditional signer who can sign after email verification.</p> :
      <form className="iw-stack" onSubmit={submit}>
        <fieldset className="iw-stack" disabled={action.busy}>
          <legend className="iw-sr">Form details</legend>
          <label>Form title<input name="title" defaultValue={template.title} maxLength={200} required /></label>
          <label>Visitor role<select aria-label="Visitor role" value={visitor} required onChange={event => setVisitor(event.target.value)}>
            <option value="">Choose a role</option>
            {publicRoles.map(index => <option key={index} value={index}>{template.roles[index].role}</option>)}
          </select></label>
          {visitor !== '' && roles.filter(role => role.index !== Number(visitor)).map(({ role, index }) => <fieldset className="iw-callout iw-two" key={index}>
            <legend>{role} · Fixed recipient</legend>
            <label>{role} name<input value={recipients[index].name} maxLength={200} required onChange={event => updateRecipient(index, 'name', event.target.value)} /></label>
            <label>{role} email<input value={recipients[index].email} type="email" maxLength={254} required onChange={event => updateRecipient(index, 'email', event.target.value)} /></label>
          </fieldset>)}
          <fieldset className="iw-two">
            <legend>Submission limits</legend>
            {limits.map(({ name, label, value, max }) => <label key={name}>{label}<input name={name} type="number" defaultValue={value} min={1} max={max} required /></label>)}
          </fieldset>
        </fieldset>
        <ErrorNotice error={action.error} />
        <button type="submit" className="iw-primary iw-fit" disabled={action.busy || visitor === ''}>{action.busy ? 'Publishing…' : 'Publish form'}</button>
      </form>}
  </section>
}

export function PublishedSigningForms({ forms, publishedId, onDisabled }: { forms: SigningForm[]; publishedId?: string; onDisabled: (id: string) => void }) {
  const action = useAction()
  const shareLink = useRef<HTMLInputElement>(null)
  useEffect(() => { shareLink.current?.focus() }, [publishedId])

  return <section className="iw-panel iw-stack" aria-label="Published signing forms">
    <h2>Published signing forms</h2>
    {forms.length === 0 && <p className="iw-muted">Choose a template to publish your first form.</p>}
    <ErrorNotice error={action.error} />
    {forms.map(form => {
      const status = form.disabledAt ? 'Disabled' : form.suspendedAt ? 'Suspended' : Date.parse(form.expiresAt) <= Date.now() ? 'Expired' : 'Published'
      return <section className="iw-callout iw-stack" aria-label={form.title} key={form.id}>
        <h3>{form.title}</h3>
        <p role="status">{status} · Template version {form.templateVersion} · Expires {shortDay(form.expiresAt)}</p>
        {status === 'Published' && <>
          <label>Share link<input ref={publishedId === form.id ? shareLink : undefined} readOnly value={form.publicUrl} onFocus={event => event.currentTarget.select()} /></label>
          <div className="iw-actions">
            <a className="iw-button" href={form.publicUrl} target="_blank" rel="noreferrer">Open signing form</a>
            <a className="iw-button" href={form.qrUrl} download>Download QR code</a>
            <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
              await request(`/api/inkwell/forms/${form.id}/disable`, { commandId: crypto.randomUUID() })
              onDisabled(form.id)
            })}>Disable form</button>
          </div>
          <details><summary>Embed on a website</summary><label>Embed code<textarea aria-label="Embed code" readOnly value={form.embedSnippet} /></label></details>
        </>}
      </section>
    })}
  </section>
}
