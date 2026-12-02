import { useEffect, useRef, useState } from 'react'
import { command, request, dateTime, type Person, type SendPolicy, type SendPolicyVersion } from './types'
import type { SendPolicyScope } from '../inkwell/send-policy-scopes'
import { ErrorNotice, useAction } from './feedback'

const names: Record<SendPolicy['source'], string> = { ad_hoc: 'Ad hoc sends', template: 'Template sends', bulk: 'Bulk sends', web_form: 'Web form sends', api: 'API sends', integration: 'HubSpot integration sends', microsoft: 'Microsoft 365 sends', salesforce: 'Salesforce integration sends' }
type TemplateChoice = { id: string; title: string }

const modes: Record<SendPolicy['mode'], string> = { off: 'Off', person: 'A person confirms each send', autonomous: 'Sends with no per-envelope approval' }

/** ADMIN-004 / SEND-001: the owner/admin's account-wide send policy for each source, saved as a new immutable version. */
export function SendPolicies({ policies, history, templates, people, refresh }: { policies: SendPolicy[]; history: SendPolicyVersion[]; templates: TemplateChoice[]; people: Person[]; refresh: () => Promise<void> }) {
  const [scopes,setScopes] = useState<(SendPolicyScope & {policies:SendPolicy[]})[]>([]), [scope,setScope]=useState('account'), [error,setError]=useState('')
  const [editing,setEditing] = useState('new-profile')
  useEffect(()=>{let live=true;void request<{scopes:typeof scopes}>('/api/inkwell/send-policy-scopes').then(value=>{if(live){setScopes(value.scopes);setError('')}}).catch(failure=>{if(live)setError(failure instanceof Error?failure.message:'Could not load groups and profiles.')});return()=>{live=false}},[policies])
  const selected = scopes.find(s=>`${s.kind}:${s.id}`===scope), shownPolicies=selected?.policies ?? policies
  const edited = scopes.find(s=>s.id===editing)
  const shownHistory=history.filter(v=>selected?v.scope===selected.kind&&v.scopeId===selected.id:v.scope==='account')
  return <><section className="iw-panel iw-stack" aria-label="Sender profiles and teams">
    <h2>Sender profiles and teams</h2>
    <p>Assign a profile to a team or to individual members. Templates-only senders use existing templates. Bulk sending requires an explicit grant for senders.</p>
    <label>Profile or team<select value={editing} onChange={event=>setEditing(event.target.value)}>
      <option value="new-profile">New profile</option><option value="new-group">New team</option>
      {scopes.map(s=><option key={s.id} value={s.id}>{s.kind==='group'?'Team':'Profile'} · {s.name}</option>)}
    </select></label>
    <ErrorNotice error={error}/>
    {(edited || editing.startsWith('new-')) && <ScopeEditor key={`${editing}-${edited?.version??0}`} existing={edited}
      kind={edited?.kind ?? (editing==='new-group'?'group':'profile')} profiles={scopes.filter(s=>s.kind==='profile')}
      people={people} onSaved={async saved=>{
        setScopes(current=>[...current.filter(s=>s.id!==saved.id),{...saved,policies:current.find(s=>s.id===saved.id)?.policies??[]}])
        setEditing(saved.id); await refresh()
      }} />}
  </section><section className="iw-panel iw-stack" aria-label="Send policies">
    <h2>Send policies</h2>
    <p>Choose, for each source, whether it may send. Every save is a new version; each sent envelope records the source, the policy versions that allowed it and a fingerprint of them.</p>
    <p className="iw-muted">If a policy turns off or changes before a deferred send is released, the send goes back to a held draft and an editor must confirm it again, even if the policy is turned back on. Envelopes already sent are never recalled. The account policy combines with every applicable member group and permission profile. These scopes only narrow authority: restrictive modes and template intersections win; approval requirements accumulate; any scheduling refusal wins.</p>
    <label>Policy scope<select aria-label="Policy scope" value={scope} onChange={event=>setScope(event.target.value)}><option value="account">Whole account</option>{scopes.map(s=><option key={s.id} value={`${s.kind}:${s.id}`}>{s.kind==='group'?'Group':'Profile'}: {s.name}</option>)}</select></label>
    <ErrorNotice error={error}/>
    {shownPolicies.map(policy => <PolicyRow key={`${policy.scope}-${policy.scopeId ?? ''}-${policy.source}-${policy.version}`} policy={policy} templates={templates} refresh={refresh} />)}
    {shownHistory.length > 0 && <details><summary>Policy history ({shownHistory.length})</summary>
      <ol>{shownHistory.map(v => <li key={`${v.source}-${v.version}`}>{names[v.source]} · version {v.version} · {modes[v.before.mode]} → {modes[v.mode]} · {v.actor} · <time dateTime={v.at ?? ''}>{dateTime(v.at ?? '')}</time>{v.reason && ` · ${v.reason}`}</li>)}</ol>
    </details>}
  </section></>
}

function ScopeEditor({ existing, kind, profiles, people, onSaved }: {
  existing?: SendPolicyScope
  kind: SendPolicyScope['kind']
  profiles: SendPolicyScope[]
  people: Person[]
  onSaved: (scope: SendPolicyScope) => Promise<void>
}) {
  const [name,setName] = useState(existing?.name??'')
  const [members,setMembers] = useState(existing?.members.filter(id=>people.some(p=>p.id===id))??[])
  const [profileId,setProfileId] = useState(existing?.profileId??'')
  const [templatesOnly,setTemplatesOnly] = useState(existing?.permissions?.templatesOnly??false)
  const [bulkSend,setBulkSend] = useState(existing?.permissions?.bulkSend??false)
  const action = useAction()
  const label = kind === 'group' ? 'team' : 'profile'
  return <form className="iw-stack" aria-label={`Edit ${label}`} onSubmit={event=>{
    event.preventDefault()
    void action.run(async()=>{
      const {scope} = await request<{scope:SendPolicyScope}>('/api/inkwell/send-policy-scopes',{
        commandId:crypto.randomUUID(), kind, name, members, expectedVersion:existing?.version??0,
        ...(existing ? {id:existing.id} : {}),
        ...(kind==='group' ? {profileId:profileId||null} : {permissions:{templatesOnly,bulkSend}}),
      })
      await onSaved(scope)
    })
  }}>
    <label>{kind==='group'?'Team name':'Profile name'}<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} /></label>
    {kind==='group' ? <label>Assigned profile<select value={profileId} onChange={e=>setProfileId(e.target.value)}>
      <option value="">No profile</option>{profiles.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
    </select></label> : <fieldset className="iw-stack">
      <legend>Sender permissions</legend>
      <label className="iw-check"><input type="checkbox" checked={templatesOnly} onChange={e=>setTemplatesOnly(e.target.checked)} />Send from existing templates only</label>
      <label className="iw-check"><input type="checkbox" checked={bulkSend} onChange={e=>setBulkSend(e.target.checked)} />Allow bulk sending</label>
    </fieldset>}
    <fieldset className="iw-stack"><legend>{kind==='group'?'Team members':'Direct members'}</legend>
      {people.filter(p=>p.role==='sender'||p.role==='viewer').map(p=><label key={p.id} className="iw-check">
        <input type="checkbox" checked={members.includes(p.id)} onChange={e=>setMembers(current=>e.target.checked?[...current,p.id]:current.filter(id=>id!==p.id))} />
        <span>{p.name} · {p.email}</span>
      </label>)}
    </fieldset>
    <ErrorNotice error={action.error}/>
    <button className="iw-fit" disabled={action.busy}>{action.busy?'Saving…':`Save ${label}`}</button>
    {existing && <p role="status">{existing.name} saved · version {existing.version}</p>}
  </form>
}
function PolicyRow({ policy, templates, refresh }: { policy: SendPolicy; templates: TemplateChoice[]; refresh: () => Promise<void> }) {
  const [mode, setMode] = useState(policy.mode), [approval, setApproval] = useState(policy.requireInternalApproval), [deferred, setDeferred] = useState(policy.deferredRelease)
  const [allTemplates, setAllTemplates] = useState(policy.templates === null), [selected, setSelected] = useState<string[]>(policy.templates ?? []), [reason, setReason] = useState('')
  const listed = [...templates, ...(policy.templates ?? []).filter(id => !templates.some(template => template.id === id)).map(id => ({ id, title: `Unavailable template (${id})` }))]
  const templateList = allTemplates ? null : selected
  const templatesChanged = policy.source !== 'ad_hoc' && (templateList === null ? policy.templates !== null : policy.templates === null || templateList.length !== policy.templates.length || templateList.some(id => !policy.templates!.includes(id)))
  const templatesControl=useRef<HTMLInputElement>(null), [recoverTemplates,setRecoverTemplates]=useState(false)
  const action = useAction(), name = names[policy.source], changed = mode !== policy.mode || approval !== policy.requireInternalApproval || deferred !== policy.deferredRelease || templatesChanged || Boolean(reason.trim())
  useEffect(()=>{if(recoverTemplates&&!action.busy){templatesControl.current?.focus();setRecoverTemplates(false)}},[recoverTemplates,action.busy])
  return <form className="iw-stack" aria-label={name} onSubmit={event => { event.preventDefault(); void action.run(async () => {
    if (policy.source === 'web_form' && mode !== 'off' && (templateList === null || templateList.length === 0)) {
      setRecoverTemplates(true)
      throw new Error('Choose at least one selected template before enabling web form sends.')
    }
    await command('account.send_policy', { scope: policy.scope, ...(policy.scopeId?{scopeId:policy.scopeId}:{}), source: policy.source, mode, requireInternalApproval: approval, deferredRelease: deferred, ...(templatesChanged ? { templates: templateList } : {}), reason: reason.trim() || null, expectedVersion: policy.version }); await refresh()
  }) }}>
    <h3>{name}</h3>
    <label>Mode <select value={mode} disabled={action.busy} onChange={event => { setMode(event.target.value as SendPolicy['mode'])}}>
      {(Object.keys(modes) as SendPolicy['mode'][]).filter(m => policy.source !== 'ad_hoc' || m !== 'autonomous').map(m => <option key={m} value={m}>{modes[m]}</option>)}
    </select></label>
    {policy.source !== 'ad_hoc' && <fieldset className="iw-stack" disabled={action.busy}>
      <legend>Allowed templates</legend>
      <label className="iw-check"><input ref={templatesControl} type="checkbox" checked={allTemplates} onChange={event => setAllTemplates(event.target.checked)} />Use all templates</label>
      {policy.source === 'web_form' && <p className="iw-muted">Enabled web form sends need a selected list with at least one template.</p>}
      {!allTemplates && <>
        <p>Select the templates this source may send. An empty list allows none.</p>
        {listed.length === 0 && <p>No templates are available. Create a template before choosing one here.</p>}
        {listed.map(template => <label className="iw-check" key={template.id}><input type="checkbox" checked={selected.includes(template.id)} onChange={event => setSelected(current => event.target.checked ? [...current, template.id] : current.filter(id => id !== template.id))} /><span style={{ overflowWrap: 'anywhere' }}>{template.title}</span></label>)}
      </>}
    </fieldset>}
    <label className="iw-check"><input type="checkbox" checked={approval} disabled={action.busy} onChange={event => { setApproval(event.target.checked)}} />Require an internal approval first</label>
    <label className="iw-check"><input type="checkbox" checked={deferred} disabled={action.busy} onChange={event => { setDeferred(event.target.checked)}} />Allow scheduled release</label>
    <label>Reason (optional)<input value={reason} maxLength={500} disabled={action.busy} onChange={event => setReason(event.target.value)} /></label>
    <ErrorNotice error={action.error} />
    <button className="iw-fit" disabled={action.busy || !changed}>{action.busy ? 'Saving…' : `Save ${name} policy`}</button>
    <p role="status">{modes[policy.mode]} · version {policy.version}{policy.source !== 'ad_hoc' ? policy.templates === null ? ' · all templates' : ` · ${policy.templates.length} selected template(s)` : ''}</p>
  </form>
}
