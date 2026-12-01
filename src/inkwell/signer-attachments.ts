import { attachmentExtension, attachmentKind, attachmentNotice, signedAttachments, type AttachmentEvidence } from './attachment-record.mjs'
import { maxAttachmentBytes, verifyAttachmentFile } from './attachment-file'
import { blobParts, download, readBlob } from './blobs'
import { readBytes } from './body'
import { canSeeDocument } from './document-visibility'
import { insist, placeRows, placeRowsSql, sha256, type Env, type Envelope } from './model'
import { accessGate, disclosureGate, liveGuard, notGroupSigner, recipientOf, sessionGuard, turn, type SigningContext } from './signing'
import { atomic, type Guard } from './storage'
import { requiredField, visibleFields } from './field-rules'

const pending = 'iw_signer_attachment_parts'

function attachmentField(context: SigningContext, id: string) {
  const field = context.envelope.fields.find(field => field.id === id && field.type === 'attachment' && field.signer === context.recipient.signer)
  insist(field && (field.document === undefined || canSeeDocument(context.envelope, field.document, context.recipient.signer)), 'Attachment not found.', 404)
  return field
}

export async function pendingAttachments(env: Env, context: SigningContext) {
  return (await env.DB.prepare(`SELECT p.field,p.sha256,p.media_type AS mediaType,p.bytes
    FROM ${pending} p JOIN iw_signers s ON p.envelope_id=s.envelope_id AND p.signer=s.signer
    WHERE p.envelope_id=? AND p.signer=? AND p.part=0 AND s.token_hash=? AND s.session_hash=? ORDER BY p.field`)
    .bind(context.envelope.id, context.recipient.row, context.recipient.token_hash, context.recipient.session_hash).all<AttachmentEvidence>()).results
}

const deletePending = (env: Env, context: SigningContext, field: string) => env.DB.prepare(`DELETE FROM ${pending} WHERE envelope_id=? AND signer=? AND field=?`)
  .bind(context.envelope.id, context.recipient.row, field)

export function clearPlaceAttachments(env: Env, id: string, index: number) {
  return env.DB.prepare(`DELETE FROM ${pending} WHERE envelope_id=? AND ${placeRowsSql}`).bind(id, ...placeRows(index))
}

export async function changeAttachment(env: Env, context: SigningContext, id: string, request: Request) {
  insist(context.verified, 'Verify your email before changing an attachment.', 401)
  const field = attachmentField(context, id)
  turn(context)
  accessGate(context)
  const signer = recipientOf(context)
  disclosureGate(signer, 'uploading an attachment', context.envelope.consumerDisclosure)
  insist(['signer', 'witness'].includes(signer.role ?? 'signer') && signer.paper?.status !== 'pending', 'This recipient cannot upload an attachment now.', 409)
  const writes = [deletePending(env, context, id)]
  let file: AttachmentEvidence | undefined
  if (request.method !== 'DELETE') {
    const bytes = await readBytes(request, maxAttachmentBytes, 'Each attachment must be at most 2 MiB.')
    const mediaType = await verifyAttachmentFile(bytes, request.headers.get('content-type')?.split(';')[0].trim() ?? '')
    file = { field: field.id, mediaType, sha256: await sha256(bytes), bytes: bytes.length }
    for (const { part, data } of blobParts(bytes)) {
      writes.push(env.DB.prepare(`INSERT INTO ${pending}(envelope_id,signer,field,part,sha256,media_type,bytes,data) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(context.envelope.id, context.recipient.row, id, part, file.sha256, mediaType, bytes.length, data))
    }
  }
  await atomic(env.DB, [liveGuard(context), sessionGuard(context)], writes)
  return { file }
}

export async function attachmentSigningWrites(env: Env, context: SigningContext, raw: Record<string, unknown>, supplied: Record<string, unknown>) {
  const { envelope, recipient } = context
  const own = envelope.fields.filter(field => field.signer === recipient.signer)
  const uploads = own.filter(field => field.type === 'attachment')
  const writes: D1PreparedStatement[] = [], guards: Guard[] = [], files: AttachmentEvidence[] = []
  if (!uploads.length) return { files, writes, guards }
  const stored = new Map((await pendingAttachments(env, context)).map(file => [file.field, file]))
  const shown = visibleFields(own, supplied)
  for (const field of uploads) {
    const file = stored.get(field.id)
    delete supplied[field.id]
    if (!shown.includes(field)) continue
    if (!file) {
      insist(!requiredField(field, own, supplied) && !raw[field.id], `Upload a file for ${field.label}.`)
    } else {
      insist(raw[field.id] === file.sha256, `The attachment for ${field.label} changed. Refresh and try again.`, 409)
      supplied[field.id] = file.sha256
      files.push(file)
      writes.push(env.DB.prepare(`INSERT INTO iw_blobs(envelope_id,kind,part,data)
        SELECT envelope_id,?,part,data FROM ${pending} WHERE envelope_id=? AND signer=? AND field=?`)
        .bind(attachmentKind(field.id), envelope.id, recipient.row, field.id))
    }
  }
  // A single snapshot guard stays inside D1's bound-parameter limit for all 20 fields.
  guards.push({
    sql: `(SELECT json_group_array(json_array(field,sha256,bytes,media_type)) FROM (
      SELECT field,sha256,bytes,media_type FROM ${pending}
      WHERE envelope_id=? AND signer=? AND part=0 ORDER BY field
    ))=?`,
    values: [envelope.id, recipient.row, JSON.stringify([...stored.values()].map(file => [file.field, file.sha256, file.bytes, file.mediaType]))],
  })
  return { files, writes, guards }
}

export async function recordAttachment(env: Env, envelope: Envelope, id: string, signer?: number) {
  const file = signedAttachments(envelope).find(file => file.field === id && (signer === undefined || file.signer === signer))
  const field = envelope.fields.find(field => field.id === id && field.type === 'attachment' && field.signer === file?.signer)
  insist(file && field, 'Attachment not found.', 404)
  const bytes = await readBlob(env.DB, envelope.id, attachmentKind(id), file.sha256, file.bytes)
  const extension = attachmentExtension(file.mediaType)
  const label = field.label.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-')
  const response = download(bytes, `${label}-${file.sha256.slice(0, 8)}.${extension}`, file.mediaType)
  response.headers.set('x-inkwell-attachment-notice', attachmentNotice)
  return response
}

export async function signerAttachment(env: Env, context: SigningContext, id: string) {
  insist(context.verified, 'Verify your email before downloading an attachment.', 401)
  accessGate(context)
  notGroupSigner(context)
  attachmentField(context, id)
  return recordAttachment(env, context.envelope, id, context.recipient.signer)
}
