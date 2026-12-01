import { PDFDocument } from 'pdf-lib'
import { readBlob } from './blobs'
import type { CommandContext } from './envelopes'
import { insistAccess } from './members'
import { appendEvent, canonical, insist, object, Refusal, sha256, text, type Envelope, type Env } from './model'
import { parsePdf } from './pdf'
import { pageText } from './pdf-text'
import { commitEnvelope, commandWrite, getEnvelope } from './storage'
import { visibleSql } from './template-shares'
import { loadTemplate, templateBytes } from './templates'

export type RevisionPin = {
  template: { id: string; title: string; version: number; sha256: string }
  entity: string
  roster: { capacity: string; name?: string; email: string }[]
  pages: string[]
  fieldsSha256: string
}

export function revisionPinEvent(envelope: Envelope) {
  return envelope.events.findLast(event => event.action === 'envelope.revision_pinned')
}

function pinOf(envelope: Envelope) {
  return revisionPinEvent(envelope)?.detail as RevisionPin | undefined
}

const words = (value: string) => value.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
const fieldsFingerprint = (fields: Envelope['fields']) => sha256(canonical(
  fields.map(({ prefill, readOnly, ...field }) => field).sort((a, b) => a.id.localeCompare(b.id)),
))

async function pageFingerprint(pdf: PDFDocument, index: number) {
  const pageDocument = await PDFDocument.create({ updateMetadata: false })
  const [page] = await pageDocument.copyPages(pdf, [index])
  pageDocument.addPage(page)
  return sha256(await pageDocument.save({ useObjectStreams: false }))
}

export async function pinRevision(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const { actor } = context
  const before = await getEnvelope(env.DB, text(input.id, 'an envelope ID'))
  await insistAccess(env, actor, before, 'edit')
  insist(before.version === input.version, 'The draft changed. Review the current document and recipients before pinning.', 409)
  insist(before.status === 'prepared' && !before.imported && !before.testMode && before.internalApproval?.state !== 'pending',
    'Pin an approved revision on a native draft before requesting approval.', 409)

  const { template, row } = await loadTemplate(env, actor, text(input.templateId, 'a published template'), 'use')
  const version = template.version ?? 1
  insist(input.templateVersion === version, 'The template was revised. Review the current version before pinning.', 409)
  insist(!template.documents && !template.supplements?.length && !before.documents && !before.supplements?.length && !before.freeForm && !before.allowPaper,
    'Revision verification requires a single PDF, fixed fields, and electronic signing.', 409)
  insist(template.roles.every(role => (!role.action || role.action === 'signer') && !role.includeWhen && !role.witnesses && !role.unresolvedIdentity && !role.linkOnly),
    'Choose a template with a fixed roster of individual signers who verify their identity.', 409)
  const entity = text(input.entity, 'the legal entity', 160)
  insist(input.confirmed === true, 'Confirm the signers are approved to act for this entity in the listed capacities.')
  const recipients = input.recipients
  insist(Array.isArray(recipients) && recipients.length === template.roles.length, 'Approve one signer per template capacity.')
  const roster = template.roles.map((role, index) => {
    const person = object(recipients[index])
    const name = text(person.name, 'an approved signer name', 120)
    const email = text(person.email, 'an approved signer email', 254).toLowerCase()
    insist(!/[\r\n\t]/.test(name), 'Use a single line for each signer name.')
    insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email address for every capacity.')
    return { capacity: role.role, name, email }
  })
  const { document } = await parsePdf(await templateBytes(env, template))
  const pages: RevisionPin['pages'] = []
  for (const index of document.getPageIndices()) {
    pages.push(await pageFingerprint(document, index))
  }
  const pin: RevisionPin = { template: { id: template.id, title: template.title, version, sha256: template.originalSha256 },
    entity, roster, pages, fieldsSha256: await fieldsFingerprint(template.fields) }
  const visible = visibleSql(actor)
  const result = { id: before.id }
  const after = structuredClone(before)
  await appendEvent(after, 'envelope.revision_pinned', actor.id, pin)
  await commitEnvelope(env, before, after, actor, [commandWrite(env.DB, actor.id, context.commandId, context.fingerprint, result)], [{
    sql: `EXISTS(SELECT 1 FROM iw_templates t WHERE t.id=? AND t.data=? AND ${visible.sql.replaceAll('?1', '?')})`,
    values: [template.id, row.data, ...Array.from({ length: (visible.sql.match(/\?1/g) ?? []).length }, () => actor.id)],
  }])
  return result
}

function rosterIssue(envelope: Envelope, pin: RevisionPin, completed: boolean) {
  for (const [index, expected] of pin.roster.entries()) {
    const signer = envelope.signers[index]
    const signing = completed && envelope.events.findLast(event => event.action === 'signer.signed' && event.detail.signer === index)
    if (!signer || signer.email.toLowerCase() !== expected.email || signer.removedAt || signer.group ||
        (expected.name && signer.name.toLowerCase() !== expected.name.toLowerCase()) ||
        (signer.role && signer.role !== 'signer') || signer.includeWhen || signer.witnesses || signer.unresolvedIdentity ||
        (completed && (!signing || !signer.signedAt || signer.paper || signing.detail.email !== expected.email ||
          signing.detail.originalSha256 !== pin.template.sha256))) {
      return `The signer in the ${expected.capacity} capacity does not match the approved roster for ${pin.entity}.`
    }
    if (signer.linkOnly) return `The signer in the ${expected.capacity} capacity must verify their identity before signing.`
  }
  if (envelope.signers.length !== pin.roster.length) return `The envelope has recipients outside the approved signer roster for ${pin.entity}.`
}

// Approved-template text can be private to its readers. Return only text from the envelope.
async function changedText(env: Env, pin: RevisionPin, draft: PDFDocument, index: number) {
  let actual: string[]
  try { actual = words(pageText(draft.getPage(index))) } catch { return '' }
  let start = 0
  try {
    const row = await env.DB.prepare('SELECT data FROM iw_templates WHERE id=?').bind(pin.template.id).first<{ data: string }>()
    if (row) {
      const template = JSON.parse(row.data) as import('./templates').Template
      if (template.originalSha256 === pin.template.sha256) {
        const { document } = await parsePdf(await templateBytes(env, template))
        const expected = words(pageText(document.getPage(index)))
        const first = actual.findIndex((word, offset) => word !== expected[offset])
        if (first >= 0) start = first
      }
    }
  } catch { /* Page fingerprints still identify the difference when text extraction is unavailable. */ }
  return actual.slice(start, start + 18).join(' ').slice(0, 180)
}

export async function revisionIssue(env: Env, envelope: Envelope, completed = false) {
  const pin = pinOf(envelope)
  if (!pin) return
  if (envelope.documents || envelope.supplements?.length || envelope.freeForm || envelope.allowPaper) {
    return 'The pinned revision requires a single PDF, fixed fields, and electronic signing.'
  }
  if (envelope.originalSha256 !== pin.template.sha256) {
    try {
      const bytes = await readBlob(env.DB, envelope.id, 'original', envelope.originalSha256)
      const { document } = await parsePdf(bytes)
      for (const index of document.getPageIndices()) {
        const expected = pin.pages[index], pageNumber = index + 1
        if (!expected) return `Page ${pageNumber} is absent from the approved revision.`
        if (await pageFingerprint(document, index) === expected) continue
        const excerpt = await changedText(env, pin, document, index)
        return `Page ${pageNumber} differs from the approved revision.${excerpt ? ` Draft text: “${excerpt}”.` : ''}`
      }
      if (document.getPageCount() < pin.pages.length) return `Page ${document.getPageCount() + 1} is missing from the draft.`
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      return 'The draft PDF could not be verified against the approved revision.'
    }
    return 'The original PDF fingerprint differs from the approved revision.'
  }
  if (await fieldsFingerprint(envelope.fields) !== pin.fieldsSha256) return 'The envelope fields differ from the approved revision.'
  return rosterIssue(envelope, pin, completed)
}

export function handoffHold(envelope: Envelope) {
  return envelope.events.find(event => event.action === 'envelope.handoff_held')
}

export async function verifyCompletedRevision(env: Env, envelope: Envelope) {
  const pin = pinOf(envelope)
  if (!pin) return
  const reason = await revisionIssue(env, envelope, true)
  await appendEvent(envelope, reason ? 'envelope.handoff_held' : 'envelope.revision_verified', 'inkwell', {
    template: pin.template, entity: pin.entity, pinHash: revisionPinEvent(envelope)!.hash, ...(reason ? { reason } : {}),
  })
}
