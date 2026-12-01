// ACCESS-001: owners and admins choose whether each member is a sender (prepares, sends and voids their own envelopes,
// and sees only those) or a viewer (reads every envelope). Owners and admins themselves are managed in Base.
import { useEffect, useState } from 'react'
import type { SendPolicyScope } from '../inkwell/send-policy-scopes'
import { command, request, type Person } from './types'
import { ErrorNotice, useAction } from './feedback'
import { roleLabel } from './shell'

export function PeopleRoles({ people, refresh }: { people: Person[]; refresh: () => Promise<void> }) {
  const action = useAction()
  return <section className="iw-panel iw-stack"><h2>People</h2>
    <p className="iw-muted">Senders prepare, send and void their own envelopes and see only those. Viewers read every envelope and change none. Owners and admins act on every envelope.</p>
    <ErrorNotice error={action.error} />
    <dl className="iw-account">{people.map(person => <div key={person.id} style={{ display: 'contents' }}><dt>{person.name || person.email}<br /><small className="iw-muted">{person.email}</small></dt><dd>{['sender', 'viewer'].includes(person.role)
      ? <label><span className="iw-sr">Role for {person.email}</span><select value={person.role} disabled={action.busy} onChange={event => { const role = event.target.value; void action.run(async () => { await command('member.role', { operatorId: person.id, role }); await refresh() }) }}><option value="sender">Sender</option><option value="viewer">Viewer</option></select></label>
      : roleLabel[person.role] ?? person.role}</dd></div>)}</dl>
  </section>
}

export function WorkspaceGroups({ people, refresh }: { people: Person[]; refresh: () => Promise<void> }) {
  const [groups, setGroups] = useState<SendPolicyScope[]>()
  const [selection, setSelection] = useState('')
  const action = useAction()
  async function load() {
    const { scopes } = await request<{ scopes: SendPolicyScope[] }>('/api/inkwell/send-policy-scopes')
    setGroups(scopes.filter(scope => scope.kind === 'group'))
  }
  useEffect(() => { void action.run(load) }, [])
  const group = groups?.find(scope => scope.id === selection)
  return <section className="iw-panel iw-stack" aria-label="Workspace groups">
    <h2>Workspace groups</h2>
    <p>Group membership controls access to folders shared with the group and which group send policies apply.</p>
    <ErrorNotice error={action.error} />
    {groups && <>
      <label>Manage workspace group<select value={selection} onChange={event => setSelection(event.target.value)}>
        <option value="">New group</option>
        {groups.map(scope => <option key={scope.id} value={scope.id}>{scope.name}</option>)}
      </select></label>
      <GroupEditor key={group ? `${group.id}:${group.version}` : 'new'} group={group} people={people} onSaved={async id => {
        await load()
        setSelection(id)
        await refresh()
      }} />
    </>}
  </section>
}

function GroupEditor({ group, people, onSaved }: { group?: SendPolicyScope; people: Person[]; onSaved: (id: string) => Promise<void> }) {
  const [name, setName] = useState(group?.name ?? '')
  const [members, setMembers] = useState(() => (group?.members ?? []).filter(id => people.some(person => person.id === id)))
  const action = useAction()
  return <form className="iw-stack" onSubmit={event => {
    event.preventDefault()
    void action.run(async () => {
      const { scope } = await request<{ scope: SendPolicyScope }>('/api/inkwell/send-policy-scopes', {
        ...(group ? { id: group.id } : {}),
        kind: 'group', name, members, expectedVersion: group?.version ?? 0, commandId: crypto.randomUUID(),
      })
      await onSaved(scope.id)
    })
  }}>
    <label>Workspace group name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
    <fieldset className="iw-stack" disabled={action.busy}>
      <legend>Group members</legend>
      {people.map(person => <label className="iw-check" key={person.id}>
        <input type="checkbox" checked={members.includes(person.id)} onChange={event => {
          const checked = event.target.checked
          setMembers(current => checked ? [...current, person.id] : current.filter(id => id !== person.id))
        }} />
        <span>{person.email}</span>
      </label>)}
    </fieldset>
    <ErrorNotice error={action.error} />
    <button className="iw-fit" disabled={action.busy}>{group ? 'Save workspace group' : 'Create workspace group'}</button>
  </form>
}
