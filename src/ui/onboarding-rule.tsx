import { useEffect, useState, type FormEvent } from 'react'
import type { OnboardingRule, OnboardingRulesView } from '../inkwell/onboarding-tasks'
import { ErrorNotice, useAction } from './feedback'
import { request } from './types'

export function OnboardingRuleEditor({ templateId }: { templateId: string }) {
  const [view, setView] = useState<OnboardingRulesView>()
  const [title, setTitle] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [dueDays, setDueDays] = useState('7')
  const action = useAction()
  const path = `/api/inkwell/templates/${encodeURIComponent(templateId)}/onboarding-rule`
  const rule = view?.rule

  useEffect(() => {
    void action.run(async () => {
      const loaded = await request<OnboardingRulesView>(path)
      setView(loaded)
      setTitle(loaded.rule?.title ?? '')
      setAssigneeId(loaded.rule?.assigneeId ?? '')
      setDueDays(String(loaded.rule?.dueDays ?? 7))
    })
  }, [path])

  function save(enabled: boolean) {
    if (!view) return
    void action.run(async () => {
      const rule = await request<OnboardingRule>(path, {
        commandId: crypto.randomUUID(), revision: view.rule?.revision ?? null, enabled,
        ...(enabled ? { title, assigneeId, dueDays: Number(dueDays) } : {}),
      })
      setView({ ...view, rule })
      setTitle(rule.title)
      setAssigneeId(rule.assigneeId)
      setDueDays(String(rule.dueDays))
    })
  }

  function enable(event: FormEvent) {
    event.preventDefault()
    save(true)
  }

  return <section className="iw-callout iw-stack" aria-label="Onboarding task rule" style={{ width: '100%' }}>
    <p>Assign one onboarding task when an envelope from this template finishes signing. Due dates use UTC calendar days. Changes apply to future sends. Updating or revoking the rule stops any pending assignments under the previous rule.</p>
    <ErrorNotice error={action.error} />
    {view && <>
      <p role="status">{rule?.enabled ? 'Onboarding rule enabled.' : rule ? 'Onboarding rule revoked.' : 'No onboarding rule set.'}</p>
      <form className="iw-stack" onSubmit={enable}>
        <label>Task title<input value={title} onChange={event => setTitle(event.target.value)} required maxLength={120} /></label>
        <label>Assign to<select value={assigneeId} onChange={event => setAssigneeId(event.target.value)} required>
          <option value="">Choose a workspace member</option>
          {assigneeId && !view.people.some(person => person.id === assigneeId) && <option value={assigneeId} disabled>Inactive workspace member</option>}
          {view.people.map(person => <option key={person.id} value={person.id}>{person.name} ({person.email})</option>)}
        </select></label>
        <label>Due in calendar days after signing<input type="number" min={1} max={365} required value={dueDays} onChange={event => setDueDays(event.target.value)} /></label>
        <div className="iw-actions">
          <button type="submit" className="iw-primary" disabled={action.busy}>{rule?.enabled ? 'Update onboarding rule' : 'Enable onboarding rule'}</button>
          {Boolean(rule?.enabled) && <button type="button" disabled={action.busy} onClick={() => save(false)}>Revoke onboarding rule</button>}
        </div>
      </form>
    </>}
  </section>
}
