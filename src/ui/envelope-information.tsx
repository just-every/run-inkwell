import { useEffect, useState } from 'react'
import type { InformationView } from '../inkwell/agent-workflows'
import { ErrorNotice, useAction } from './feedback'
import { dateTime, request, type Envelope } from './types'

const outstanding = ['pending', 'sending', 'sent', 'uncertain']
const statuses: Record<string, string> = {
  pending: 'Question pending',
  sending: 'Sending question',
  sent: 'Question sent · Waiting for reply',
  uncertain: 'Delivery uncertain · Waiting for reply',
  rejected: 'Email rejected · Review the contact and approve a new question',
  flagged: 'Flagged for review · Agreement unchanged',
}
const wrap = { overflowWrap: 'anywhere' } as const

export function EnvelopeInformation({ envelope, refresh }: { envelope: Envelope; refresh: () => Promise<void> }) {
  const base = `/api/inkwell/envelopes/${encodeURIComponent(envelope.id)}/information`
  const action = useAction()
  const [data, setData] = useState<InformationView>()
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [w9Email, setW9Email] = useState('')

  useEffect(() => {
    let current = true
    setLoading(true)
    setLoadError('')
    void request<InformationView>(base).then(result => {
      if (current) setData(result)
    }).catch(error => {
      if (!current) return
      setData(undefined)
      setLoadError(error instanceof Error ? error.message : 'Could not load missing information.')
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [base, envelope.version, revision])

  async function refreshInformation() {
    setLoading(true)
    try { await refresh() } finally { setRevision(value => value + 1) }
  }

  async function ask(kind: 'title' | 'w9', email: string, fieldId?: string) {
    await request('/api/inkwell/information', { id: envelope.id, version: envelope.version, kind, email, fieldId, approveContact: true })
    if (kind === 'w9') setW9Email('')
    await refreshInformation()
  }

  const busy = action.busy || loading
  const mayAsk = data?.draftOpen && data.mailReady
  const replies = new Map(data?.replies.map(reply => [reply.id, reply]))

  return <section className="iw-stack" aria-label="Missing information">
    <h3>Missing information</h3>
    <ErrorNotice error={action.error || loadError} />
    {loading && !data && <p role="status">Loading missing information…</p>}
    {data && <>
      {envelope.status === 'prepared' && <>
        {!data.draftOpen && <p className="iw-muted">Questions can be sent from an unlocked, unexpired draft.</p>}
        {data.draftOpen && !data.mailReady && <p className="iw-muted">To send questions, configure Resend receiving and use Resend, SendGrid or Cloudflare for outbound mail.</p>}
        {data.missing.length === 0 && <p>No signer titles or W-9 requests outstanding.</p>}
        {data.missing.map(item => {
          if (data.requests.some(entry => entry.kind === item.kind && entry.fieldId === ('fieldId' in item ? item.fieldId : undefined) && entry.replyOpen)) return null
          if (item.kind === 'title') {
            const signer = envelope.signers[item.signer]
            if (!signer) return null
            const label = envelope.fields.find(field => field.id === item.fieldId)?.label ?? 'Signing title'
            return <div className="iw-stack iw-callout" key={`title-${item.fieldId}`}>
              <strong>{signer.name ? `Missing title for ${signer.name}` : 'Missing title for an unassigned signer'}</strong>
              {signer.group || !signer.email ? <p>Title questions require an assigned individual signer.</p> : <>
                <p style={wrap}>{label} · {signer.email}</p>
                <p>{data.questions.title}</p>
                {mayAsk && <button type="button" className="iw-fit" disabled={busy} onClick={() => void action.run(() => ask('title', signer.email, item.fieldId))}>Approve and email title question</button>}
              </>}
            </div>
          }
          return <form className="iw-stack iw-callout" key="w9" onSubmit={event => {
            event.preventDefault()
            if (mayAsk && !busy) void action.run(() => ask('w9', w9Email))
          }}>
            <strong>W-9 request</strong>
            <p>Request a W-9 if this agreement needs one. Received PDFs are private to envelope editors.</p>
            <p>{data.questions.w9}</p>
            {mayAsk && <>
              <label>W-9 contact email<input type="email" required maxLength={254} value={w9Email} onChange={event => setW9Email(event.target.value)} /></label>
              <button className="iw-fit" disabled={busy || !w9Email}>Approve and email W-9 question</button>
            </>}
          </form>
        })}
      </>}
      {data.requests.length > 0 && <div className="iw-stack">
        <h4>Questions and replies</h4>
        {[...data.requests].reverse().map(entry => {
          const reply = entry.answer && replies.get(entry.answer.replyId)
          const status = entry.state === 'merged'
            ? entry.kind === 'title' ? 'Title added to draft' : 'W-9 received privately'
            : !entry.replyOpen && outstanding.includes(entry.state) ? 'Closed to replies' : statuses[entry.state] ?? entry.state
          return <div className="iw-stack iw-callout" key={entry.id} style={wrap}>
            <p><strong>{entry.kind === 'title' ? 'Signing title' : 'W-9'} · {status}</strong></p>
            <p>Approved contact {entry.recipient} · {dateTime(entry.at)}</p>
            <p>{entry.question}</p>
            {entry.answer && <details className="iw-stack">
              <summary>Authenticated reply from {entry.answer.from}</summary>
              <p>Email reference {entry.answer.providerMessageId} · {dateTime(entry.answer.at)}</p>
              {reply?.body && <p style={{ whiteSpace: 'pre-wrap' }}>{reply.body}</p>}
            </details>}
          </div>
        })}
      </div>}
      {data.attachments.length > 0 && <div className="iw-stack">
        <h4>Private attachments</h4>
        {data.attachments.map(attachment => <div key={attachment.id} style={wrap}>
          <a href={`${base}/attachments/${encodeURIComponent(attachment.id)}`} download>Download private {attachment.label}</a>
          <p>Authenticated email from {attachment.source.from} · {dateTime(attachment.source.at)}</p>
          <p>Email reference {attachment.source.providerMessageId}</p>
        </div>)}
      </div>}
    </>}
    <button type="button" className="iw-fit" disabled={busy} onClick={() => void action.run(refreshInformation)}>Refresh missing information</button>
  </section>
}
