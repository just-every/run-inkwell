import type { AttachmentType } from './attachment-file'
import type { Envelope } from './model'

export interface AttachmentEvidence { field: string; sha256: string; mediaType: AttachmentType; bytes: number }
export function attachmentKind(field: string): string
export const attachmentNotice: string
export function signedAttachments(envelope: Envelope): (AttachmentEvidence & { signer: number })[]
export function validAttachmentRecord(envelope: Envelope, canonical: (value: unknown) => string, digest: (value: string) => Promise<string>): Promise<boolean>
