import { useState } from 'react'
import { command, request, type Person } from './types'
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

export function PeopleRoles({ people, refresh }: { people: Person[]; refresh: () => Promise<void> }) {
  const action = useAction()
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
      : roleLabel[person.role] ?? person.role}</dd></div>)}</dl>
  </section>
}
