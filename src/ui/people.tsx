// ACCESS-001: owners and admins choose whether each member is a sender (prepares, sends and voids their own envelopes,
// and sees only those) or a viewer (reads every envelope). Owners and admins themselves are managed in Base.
import { useState } from 'react'
import { command, request, type DepartingSender, type Person } from './types'
import { ErrorNotice, useAction } from './feedback'
import { roleLabel } from './shell'

export function PeopleRoles({ people, departingSenders, refresh }: { people: Person[]; departingSenders: DepartingSender[]; refresh: () => Promise<void> }) {
  const action = useAction()
  const [deactivating, setDeactivating] = useState('')
  return <section className="iw-panel iw-stack"><h2>People</h2>
    <p className="iw-muted">Senders prepare, send and void their own envelopes and see only those. Viewers read every envelope and change none. Owners and admins act on every envelope.</p>
    <ErrorNotice error={action.error} />
    <dl className="iw-account">{people.map(person => <div key={person.id} style={{ display: 'contents' }}><dt>{person.name || person.email}<br /><small className="iw-muted">{person.email}</small></dt><dd>{['sender', 'viewer'].includes(person.role)
      ? <label><span className="iw-sr">Role for {person.email}</span><select value={person.role} disabled={action.busy} onChange={event => { const role = event.target.value; void action.run(async () => { await command('member.role', { operatorId: person.id, role }); await refresh() }) }}><option value="sender">Sender</option><option value="viewer">Viewer</option></select></label>
      : roleLabel[person.role] ?? person.role}
      {person.role === 'sender' && <div className="iw-stack">{deactivating === person.id ? <>
        <p>This ends {person.name || person.email}’s workspace access. Recipients can keep using their current signing links.</p>
        <div className="iw-actions">
          <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
            await request('/auth/operator/status', { operatorId: person.id, status: 'inactive' })
            setDeactivating('')
            await refresh()
          })}>Confirm deactivation</button>
          <button type="button" disabled={action.busy} onClick={() => setDeactivating('')}>Cancel</button>
        </div>
      </> : <button type="button" className="iw-fit" aria-label={`Deactivate ${person.email}`} disabled={action.busy} onClick={() => setDeactivating(person.id)}>Deactivate</button>}</div>}
    </dd></div>)}</dl>
    <TransferWork people={people} departingSenders={departingSenders} refresh={refresh} />
  </section>
}

function TransferWork({ people, departingSenders, refresh }: { people: Person[]; departingSenders: DepartingSender[]; refresh: () => Promise<void> }) {
  const action = useAction()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [status, setStatus] = useState('')
  const eligible = people.filter(person => ['sender', 'admin', 'owner'].includes(person.role))
  const owner = eligible.find(person => person.id === to)
  const option = (person: DepartingSender) => <option key={person.id} value={person.id}>{person.name ? `${person.name} (${person.email})` : person.email}</option>
  return <>
    {departingSenders.length > 0 && <form className="iw-stack iw-quiet" onSubmit={event => {
      event.preventDefault()
      if (!owner) return
      setStatus('')
      void action.run(async () => {
        const result = await command<{ envelopes: number; templates: number }>('member.transfer_work', { from, to })
        const { envelopes, templates } = result
        setStatus(`Transferred ${envelopes} ${envelopes === 1 ? 'envelope' : 'envelopes'} and ${templates} ${templates === 1 ? 'template' : 'templates'} to ${owner.name || owner.email}.`)
        setFrom('')
        setTo('')
        await refresh()
      })
    }}>
      <h3>Transfer a departing sender’s work</h3>
      <p>Move all their envelopes and templates to a new owner. Recipients can keep using their original signing links.</p>
      <label>Deactivated sender<select required disabled={action.busy} value={from} onChange={event => setFrom(event.target.value)}><option value="">Choose a sender</option>{departingSenders.map(option)}</select></label>
      <label>New owner<select required disabled={action.busy} value={to} onChange={event => setTo(event.target.value)}><option value="">Choose a new owner</option>{eligible.map(option)}</select></label>
      <button className="iw-fit" disabled={action.busy || !from || !owner}>Transfer work</button>
    </form>}
    <ErrorNotice error={action.error} />
    {status && <p role="status">{status}</p>}
  </>
}
