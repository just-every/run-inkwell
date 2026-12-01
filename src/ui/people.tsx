import { useState } from 'react'
import { command, request, type DepartingSender, type Person } from './types'
import { ErrorNotice, useAction } from './feedback'
import { roleLabel } from './shell'

const invitationErrors: Record<string, string> = {
  invitation_conflict: 'This email already belongs to a workspace account. Check the People list and confirm the address.',
  invalid_display_name: 'Enter the member’s name.',
  invalid_email: 'Enter a complete email address.',
  email_not_allowed: 'This email address is outside the workspace’s sign-in policy.',
  mail_unavailable: 'Invitation email is unavailable. Check the workspace mail settings, then try again.',
  rate_limited: 'Too many invitation requests. Wait a few minutes and try again.',
  unauthenticated: 'Sign in again before inviting a member.',
  forbidden: 'Only an owner or admin can invite a member.',
}

export function PeopleRoles({ people, departingSenders, refresh }: { people: Person[]; departingSenders: DepartingSender[]; refresh: () => Promise<void> }) {
  const action = useAction()
  const [deactivating, setDeactivating] = useState('')
  const invitation = useAction()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [invitedEmail, setInvitedEmail] = useState('')
  return <section className="iw-panel iw-stack"><h2>People</h2>
    <p className="iw-muted">Senders work on their own envelopes and can open envelopes shared with them or assigned to them for approval. Viewers can read every native envelope. Owners and admins manage every native envelope.</p>
    <form className="iw-stack" onSubmit={event => {
      event.preventDefault()
      setInvitedEmail('')
      void invitation.run(async () => {
        const address = email.trim()
        try {
          await request('/auth/invite', { displayName: name.trim(), email: address, role: 'member', returnTo: '/app' })
        } catch (error) {
          const code = error instanceof Error ? error.message : ''
          throw new Error(Object.hasOwn(invitationErrors, code) ? invitationErrors[code] : 'Could not request the invitation. Try again.')
        }
        setInvitedEmail(address)
        setName('')
        setEmail('')
      })
    }}>
      <h3>Invite a member</h3>
      <p>New members join as Viewers with access to every native envelope. Once they join, refresh this page to change their role.</p>
      <div className="iw-two">
        <label>Member name<input required maxLength={120} value={name} disabled={invitation.busy} onChange={event => setName(event.target.value)} /></label>
        <label>Member email<input required type="email" value={email} disabled={invitation.busy} onChange={event => setEmail(event.target.value)} /></label>
      </div>
      <button type="submit" className="iw-fit" disabled={invitation.busy}>{invitation.busy ? 'Inviting…' : 'Send member invitation'}</button>
      <p role="status" className={invitedEmail ? undefined : 'iw-sr'}>{invitedEmail && `Invitation requested for ${invitedEmail}.`}</p>
      <ErrorNotice error={invitation.error} />
    </form>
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
