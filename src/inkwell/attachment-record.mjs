export const attachmentKind = field => `attachment-${field}`
export const attachmentExtension = mediaType => ({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' })[mediaType]
export const attachmentNotice = 'Uploaded by the signer · not scanned or opened by Inkwell'

export function signedAttachments(envelope) {
  return envelope.events.flatMap(event => event.action === 'signer.signed' && Array.isArray(event.detail?.attachments)
    ? event.detail.attachments.map(file => ({ ...file, signer: event.detail.signer }))
    : [])
}

export async function validAttachmentRecord(envelope, canonical, digest) {
  const fields = envelope.fields.filter(field => field.type === 'attachment')
  if (fields.length > 20 || new Set(fields.map(field => field.id)).size !== fields.length) return false
  for (const [i, signer] of envelope.signers.entries()) {
    const own = fields.filter(field => field.signer === i)
    const event = envelope.events.findLast(event => event.action === 'signer.signed' && event.detail.signer === i)
    const supplied = own.filter(field => signer.values?.[field.id])
    if (signer.signedAt && signer.paper?.status !== 'accepted' && own.some(field =>
      field.required !== false && !field.condition && !field.requiredWhen && !signer.values?.[field.id])) return false
    const files = event?.detail.attachments ?? []
    if (!Array.isArray(files) || files.length !== supplied.length) return false
    if (!files.length) continue
    if (!signer.signedAt || !event || event.detail.valuesSha256 !== await digest(canonical(signer.values))) return false
    for (const field of supplied) {
      const file = files.find(file => file?.field === field.id)
      if (!file || file.sha256 !== signer.values[field.id] || !/^[a-f0-9]{64}$/.test(file.sha256)
        || !['application/pdf', 'image/png', 'image/jpeg'].includes(file.mediaType)
        || !Number.isInteger(file.bytes) || file.bytes < 1 || file.bytes > 2 * 1024 * 1024) return false
    }
  }
  return signedAttachments(envelope).length === fields.filter(field => envelope.signers[field.signer]?.values?.[field.id]).length
}
