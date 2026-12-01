import { attachmentNotice, type AttachmentEvidence } from '../inkwell/attachment-record.mjs'
import type { Field } from './types'

export function SignedAttachmentDownloads({ base, fields, files }: { base: string; fields: Field[]; files: AttachmentEvidence[] }) {
  if (!files.length) return null
  return <section className="iw-stack" aria-label="Signed attachments">
    <h3>Signed attachments</h3>
    <p>{attachmentNotice}.</p>
    <ul>{files.map(file => <li key={file.field}>
      <a href={`${base}/attachments/${encodeURIComponent(file.field)}`} download>
        Download {fields.find(field => field.id === file.field)?.label ?? 'attachment'}
      </a> · {file.bytes.toLocaleString('en-US')} bytes
    </li>)}</ul>
  </section>
}
