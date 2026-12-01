import { useState } from 'react'
import { command, request, type Person } from './types'
import { ErrorNotice, useAction } from './feedback'
import { roleLabel } from './shell'

export function PeopleRoles({ people, refresh }: { people: Person[]; refresh: () => Promise<void> }) {
  const action = useAction()
  const invitation = useAction()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [invitedEmail, setInvitedEmail] = useState('')
  return <section className="iw-panel iw-stack"><h2>People</h2>
    <p className="iw-muted">Senders work on their own envelopes and can open envelopes shared with them or assigned to them for approval. Viewers can read every envelope without editing it. Owners and admins act on every envelope.</p>
    <form className="iw-stack" onSubmit={event => {
      event.preventDefault()
      setInvitedEmail('')
      void invitation.run(async () => {
        await request('/auth/invite', { displayName: name.trim(), email: email.trim(), role: 'member', returnTo: '/app' })
        setInvitedEmail(email.trim())
        setName('')
        setEmail('')
      })
    }}>
      <h3>Invite a member</h3>
      <p>After accepting the email invitation, the member joins as a viewer. Refresh this page to see them and choose their role.</p>
      <div className="iw-two">
        <label>Member name<input required maxLength={120} value={name} disabled={invitation.busy} onChange={event => setName(event.target.value)} /></label>
        <label>Member email<input required type="email" value={email} disabled={invitation.busy} onChange={event => setEmail(event.target.value)} /></label>
      </div>
      <button className="iw-fit" disabled={invitation.busy}>{invitation.busy ? 'Inviting…' : 'Send member invitation'}</button>
      {invitedEmail && <p role="status">Invitation requested for {invitedEmail}.</p>}
      <ErrorNotice error={invitation.error} />
    </form>
    <ErrorNotice error={action.error} />
    <dl className="iw-account">{people.map(person => <div key={person.id} style={{ display: 'contents' }}><dt>{person.name || person.email}<br /><small className="iw-muted">{person.email}</small></dt><dd>{['sender', 'viewer'].includes(person.role)
      ? <label><span className="iw-sr">Role for {person.email}</span><select value={person.role} disabled={action.busy} onChange={event => { const role = event.target.value; void action.run(async () => { await command('member.role', { operatorId: person.id, role }); await refresh() }) }}><option value="sender">Sender</option><option value="viewer">Viewer</option></select></label>
      : roleLabel[person.role] ?? person.role}</dd></div>)}</dl>
  </section>
}
