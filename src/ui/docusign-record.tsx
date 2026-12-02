import type { DocusignEvidence } from '../inkwell/docusign-evidence'

type Row = Record<string, unknown>
const text = (value: unknown) => typeof value === 'string' ? value : ''
const rows = (value: unknown): Row[] => Array.isArray(value) ? value : []

export function DocusignRecord({ evidence, base }: { evidence: DocusignEvidence; base: string }) {
 const { envelope, recipients, customFields, audit, artifacts } = evidence
 const sender = envelope.sender as Row | undefined
 const fields = [...rows(customFields.textCustomFields), ...rows(customFields.listCustomFields)]
 return <section className="iw-stack" aria-label="Docusign evidence">
  <h3>Docusign evidence</h3>
  <dl>
   <div><dt>Source envelope</dt><dd>{text(envelope.envelopeId)}</dd></div>
   <div><dt>Source status</dt><dd>{text(envelope.status)}</dd></div>
   <div><dt>Source sender</dt><dd>{text(sender?.userName)} · {text(sender?.email)}</dd></div>
   <div><dt>Created</dt><dd>{text(envelope.createdDateTime)}</dd></div>
   {['completed', 'declined', 'voided'].map(state => text(envelope[state + 'DateTime']) &&
    <div key={state}><dt>{state[0].toUpperCase() + state.slice(1)}</dt><dd>{text(envelope[state + 'DateTime'])}</dd></div>)}
   {text(envelope.voidedReason) && <div><dt>Void reason</dt><dd>{text(envelope.voidedReason)}</dd></div>}
   {text(envelope.emailBlurb) && <div><dt>Message</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{text(envelope.emailBlurb)}</dd></div>}
  </dl>
  <details><summary>Source recipients</summary><ul>
   {Object.entries(recipients).flatMap(([role, value]) => rows(value).map((row, index) =>
    <li key={role + ':' + index}>{text(row.name)} · {text(row.email)} · {role} · order {text(row.routingOrder)} · {text(row.status)} {text(row.signedDateTime)}</li>))}
  </ul></details>
  {fields.length > 0 && <details><summary>Source custom fields</summary><dl>{fields.map((row, index) =>
   <div key={index}><dt>{text(row.name)}</dt><dd>{text(row.value)}</dd></div>)}</dl></details>}
  <div className="iw-artifacts">
   {artifacts.map(file => <a key={file.kind} className="iw-button" href={`${base}/artifacts/${file.kind}`} download>{file.name}</a>)}
   <a className="iw-button" href={`${base}/artifacts/provider-audit`} download>Docusign audit JSON ({rows(audit.auditEvents).length} events)</a>
   <a className="iw-button" href={`${base}/artifacts/custody`} download>Record custody export</a>
  </div>
 </section>
}
