import { useState } from 'react'
import { displayFieldValue, generatedField } from '../inkwell/business-fields'
import type { DraftContext } from '../inkwell/agent-workflows'
import { ErrorNotice, useAction } from './feedback'
import { command, type Envelope } from './types'
import type { Template } from './templates'

export function DealDraft({ templates, onCancel, onDraft }: { templates: Template[]; onCancel: () => void; onDraft: (id: string) => Promise<void> }) {
  const [stage, setStage] = useState(''), [deal, setDeal] = useState(''), [dealReference, setDealReference] = useState('')
  const [email, setEmail] = useState(''), [emailReference, setEmailReference] = useState('')
  const action = useAction()
  const template = templates.find(item => item.stages?.some(name => name.toLowerCase() === stage.trim().toLowerCase()))
  const fields = template?.fields.filter(field => !generatedField(field) && !field.calculation && !field.readOnly && field.type !== 'stamp')
  return <section className="iw-panel iw-prepare">
    <div className="iw-section-head"><h1>Draft from deal and email</h1><button type="button" disabled={action.busy} onClick={onCancel}>Cancel</button></div>
    <form className="iw-stack" onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const accessCodes = Object.fromEntries(template?.roles.flatMap((role, index) => role.accessCode ? [[String(index + 1), form.get(`access-code-${index}`)]] : []) ?? [])
      void action.run(async () => {
        const { id } = await command<{ id: string }>('template.draft_from_context', {
          stage, deal: { reference: dealReference, excerpt: deal }, ...(email.trim() ? { email: { reference: emailReference, excerpt: email } } : {}),
          ...(template ? { expectedTemplate: { id: template.id, version: template.version ?? 1 }, accessCodes } : {}),
        })
        await onDraft(id)
      })
    }}>
      <label>Deal stage<input list="iw-deal-stages" required maxLength={100} value={stage} onChange={event => setStage(event.target.value)} /></label>
      <datalist id="iw-deal-stages">{templates.flatMap(item => (item.stages ?? []).map(stage => <option value={stage} key={stage}>{item.title}</option>))}</datalist>
      {template && <p>Approved template {template.title} · version {template.version ?? 1}</p>}
      <p className="iw-muted">Supply one fact per line in <code>Label: value</code> format. Use template field labels and give each recipient’s name and email using their role, for example <code>Client email: amy@example.com</code>. Omit facts you cannot confirm.</p>
      {template && <details><summary>Context labels for this template</summary>
        <ul>{template.roles.map((role, index) => !role.unresolvedIdentity && <li key={role.role}>{role.role} name, {role.role} email, {role.role} title, {role.role} entity{(role.sms || role.providerAuth === 'voice') && `, ${role.role} phone`}. You can also use labels such as <code>role.{index + 1}.email</code>.</li>)}</ul>
        {fields?.length ? <ul>{fields.map(field => <li key={field.id}>{field.label} <code>field.{field.id}</code></li>)}</ul> : null}
      </details>}
      <label>Deal reference<input required maxLength={64} value={dealReference} onChange={event => setDealReference(event.target.value)} /></label>
      <label>Deal data<textarea required rows={5} maxLength={12000} value={deal} onChange={event => setDeal(event.target.value)} /></label>
      <label>Email reference<input required={Boolean(email.trim())} maxLength={64} value={emailReference} onChange={event => setEmailReference(event.target.value)} /></label>
      <label>Email excerpts (optional)<textarea rows={5} maxLength={12000} value={email} onChange={event => setEmail(event.target.value)} /></label>
      {template?.roles.some(role => role.accessCode) && <div className="iw-stack" key={`${template.id}:${template.version ?? 1}`}>
        {template.roles.map((role, index) => role.accessCode && <label key={role.role}>{role.role} access code<input type="password" name={`access-code-${index}`} autoComplete="new-password" required minLength={4} maxLength={32} /></label>)}
      </div>}
      <ErrorNotice error={action.error} />
      <button className="iw-primary iw-fit" disabled={action.busy}>{action.busy ? 'Preparing…' : 'Prepare draft'}</button>
    </form>
  </section>
}

export function StageApproval({ templates, onChange }: { templates: Template[]; onChange: () => Promise<void> }) {
  const [stage, setStage] = useState(''), [templateId, setTemplateId] = useState(''), [saved, setSaved] = useState('')
  const action = useAction(), selected = templates.find(template => template.id === templateId)
  function save(revoke: boolean) {
    setSaved('')
    void action.run(async () => {
      const result = await command<{ stage: string }>('template.approve_stage', { stage, id: selected?.id, version: selected?.version ?? 1, revoke })
      await onChange()
      setSaved(revoke ? `Approval removed for ${result.stage}.` : `${selected?.title} version ${selected?.version ?? 1} approved for ${result.stage}.`)
    })
  }
  return <details className="iw-callout">
    <summary>Approve a template for a deal stage</summary>
    <form className="iw-stack" onSubmit={event => { event.preventDefault(); save(false) }}>
      <label>Stage to approve<input required maxLength={100} value={stage} onChange={event => setStage(event.target.value)} /></label>
      <label>Template version<select required value={templateId} onChange={event => setTemplateId(event.target.value)}>
        <option value="">Choose a template</option>
        {templates.map(template => <option value={template.id} key={template.id}>{template.title} · version {template.version ?? 1}</option>)}
      </select></label>
      <div className="iw-actions"><button type="submit" disabled={action.busy || !stage.trim() || !selected}>Approve stage template</button><button type="button" disabled={action.busy || !stage.trim()} onClick={() => save(true)}>Remove stage approval</button></div>
      {saved && <p role="status">{saved}</p>}<ErrorNotice error={action.error} />
    </form>
  </details>
}

export function DealDraftReview({ envelope }: { envelope: Envelope }) {
  const context = envelope.events.find(event => event.action === 'agent.context_prepared')?.detail as DraftContext | undefined
  if (!context) return null
  const fields = envelope.fields.filter(field => field.prefill)
  return <section className="iw-stack iw-context-sources" aria-label="Deal and email sources">
    <h3>Deal stage {context.stage}</h3>
    {envelope.template && <p>{envelope.template.title} · version {envelope.template.version}</p>}
    <p>Values from the supplied deal and email are unverified. Confirm them and each recipient’s signing authority before approving.</p>
    {context.recipients.map((proposal, index) => {
      const recipient = envelope.signers[index]
      if (!proposal || !recipient || recipient.removedAt) return null
      const sameName = recipient.name === proposal.name.value, sameEmail = recipient.email === proposal.email.value
      return <dl className="iw-stack" key={index} aria-label={`${proposal.role} sources`}>
        <div><dt>{proposal.role} name</dt><dd>{recipient.name} · {sameName ? proposal.name.source : 'Sender edit'}</dd></div>
        <div><dt>{proposal.role} email</dt><dd>{recipient.email} · {sameEmail ? proposal.email.source : 'Sender edit'}</dd></div>
        {sameName && sameEmail && proposal.title && <div><dt>Proposed title</dt><dd>{proposal.title.value} · {proposal.title.source}</dd></div>}
        {sameName && sameEmail && proposal.entity && <div><dt>Proposed entity</dt><dd>{proposal.entity.value} · {proposal.entity.source}</dd></div>}
        {proposal.phone && <div><dt>{proposal.role} phone source</dt><dd>{recipient.phone === proposal.phone.value ? proposal.phone.source : 'Review the saved phone number'}</dd></div>}
      </dl>
    })}
    {fields.length > 0 && <dl className="iw-stack" aria-label="Prefilled field sources">{fields.map(field => <div key={field.id}>
      <dt>{field.label}</dt><dd>{displayFieldValue(field, field.prefill!.value)} · {field.prefill!.source}</dd>
    </div>)}</dl>}
  </section>
}
