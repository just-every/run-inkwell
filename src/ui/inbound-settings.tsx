import { useEffect, useState } from 'react'
import type { inboundGrantView } from '../inkwell/agent-workflows'
import { ErrorNotice, useAction } from './feedback'
import { request, type Person } from './types'

type GrantView = Awaited<ReturnType<typeof inboundGrantView>>
const path = '/api/inkwell/inbound-grant'

export function InboundSettings({ people }: { people: Person[] }) {
  const action = useAction()
  const [view, setView] = useState<GrantView>()
  const [allowReturn, setAllowReturn] = useState(false)
  const [copied, setCopied] = useState(false)
  const signers = people.filter(person => ['owner', 'admin', 'sender'].includes(person.role))
  const grant = view?.grant
  const forwardingAddress = grant?.address
  async function load() { setView(await request<GrantView>(path)) }
  useEffect(() => { void action.run(load) }, [])

  return <section className="iw-panel iw-stack" aria-label="Inbound agreements">
    <h2>Inbound agreements</h2>
    <p>Have one approved email address forward a single PDF to Inkwell for an internal signer to review and sign.</p>
    <ErrorNotice error={action.error} />
    {!view && !action.error && <p role="status">Loading inbound agreement settings…</p>}
    {!view && action.error && <button className="iw-fit" disabled={action.busy} onClick={() => void action.run(load)}>Try again</button>}
    {view && !view.mailReady && <p role="status">Configure authenticated inbound and outbound email to receive forwarded agreements.</p>}
    {grant ? <>
      <p role="status">Inbound grant active.</p>
      <p><strong>Approved forwarder</strong> {grant.forwarder}</p>
      <p><strong>Internal signer</strong> {grant.signer || grant.signerEmail} · {grant.role}</p>
      <p>{grant.returnTo ? <>The owner may return executed copies to <strong>{grant.returnTo}</strong>.</> : 'This grant permits intake only.'}</p>
      {forwardingAddress && <>
        <p>Share this private forwarding address only with the approved forwarder.</p>
        <label>Forwarding address<input readOnly value={forwardingAddress} /></label>
        <button type="button" className="iw-fit" disabled={action.busy} onClick={() => void action.run(async () => {
          await navigator.clipboard.writeText(forwardingAddress)
          setCopied(true)
        })}>{copied ? 'Copied' : 'Copy address'}</button>
      </>}
      {view?.mailReady && !forwardingAddress && <p>The forwarding address is unavailable. Revoke this grant and create a new one to resume intake.</p>}
      <p>Revoking closes this address and prevents returns that still depend on this grant.</p>
      <button className="iw-fit" disabled={action.busy} onClick={() => void action.run(async () => {
        await request(path, { revoke: true })
        setAllowReturn(false)
        setCopied(false)
        await load()
      })}>Revoke inbound grant</button>
    </> : view?.mailReady && <>
      <p role="status">No active inbound grant.</p>
      <form className="iw-stack" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        void action.run(async () => {
          await request(path, {
            approve: true,
            forwarder: fields.get('forwarder'),
            role: fields.get('role'),
            memberId: fields.get('memberId'),
            allowReturn,
            ...(allowReturn ? { returnTo: fields.get('returnTo') } : {}),
          })
          await load()
        })
      }}>
        <label>Approved forwarder email<input required name="forwarder" type="email" maxLength={254} /></label>
        <label>Business signing role<input required name="role" maxLength={100} /></label>
        <label>Internal signer<select required name="memberId" defaultValue="">
          <option value="">Choose an active sender</option>
          {signers.map(person => <option key={person.id} value={person.id}>{person.name ? `${person.name} (${person.email})` : person.email}</option>)}
        </select></label>
        <label className="iw-check"><input type="checkbox" disabled={!view.returnReady} checked={allowReturn} onChange={event => setAllowReturn(event.target.checked)} />Allow the owner to return executed copies</label>
        {!view.returnReady && <p>Configure an outbound email provider that supports PDF attachments to enable returns.</p>}
        {allowReturn && <label>Return recipient email<input required name="returnTo" type="email" maxLength={254} /></label>}
        <button className="iw-primary iw-fit" disabled={action.busy}>Grant inbound preparation</button>
      </form>
    </>}
  </section>
}
