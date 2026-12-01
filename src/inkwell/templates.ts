import { loadSigningBrand } from './brands'
import { adHocPreparationGuard } from './send-policy-scopes'
import {watermark} from './test-mode'
import { readWordTemplate, wordPdfName, wordTemplateFields, wordTemplateWrites, type WordTemplate } from './template-word'
import { wordPdf } from './word-converter'
import { wordSource } from './word-merge'
import { configurePayment } from './payment-authority'
import { providerChoice, requireProvider } from './provider-auth'
import { parsePaymentRequirement, samePaymentRequirement, type PaymentRequirement } from './payment-requirement'
import { customEnvelopeFields } from './envelope-metadata'
import { apiCommandActor } from './api-command'
import { approvePreparedEnvelope } from './envelopes'
import { validateDocumentAudience, remapSignerAudience } from './document-visibility'
import { consumedUploadWrites, readDocuments, documentFields, documentInputFields, documentWrites, stageBytes, stagedBlobWrites, type EnvelopeDocument } from './documents'
import { verifyTemplateDocument, templateOriginal, templateDocumentWrites } from './template-documents'
import { envelopeDefaults } from './envelope-defaults'
import {delegatedPlaces,validateDelegationGrants,copiedDelegation,validateActionDocuments,requireDelegationAuthority} from './delegation-grants'
import { recipientRole, witnessRule, validateRoleFields, validateRecipientCount } from './recipient-roles'
import { normalizeRoutingRule, validateRouting } from './routing'
// TMPL-001: a template keeps one fixed PDF with its roles in routing order, fields, messages, reminders, expiry and
// identity settings; sending from it asks only for each role's person (and the access code a role needs), and the new
// envelope is prepared exactly as `envelope.prepare` would prepare it, then approved like any other.
import { applyPrefillPayload } from './prefill'
import { blobWrites, download, fromBase64, readBlob } from './blobs'
import { parsePdf, validateFields, validatePdfText, validatePrefilledFields } from './pdf'
import { appendEvent, id, insist, now, object, sha256, text, type Actor, type Env, type Field, type Envelope, type Supplement } from './model'
import { atomic, commandWrite, getEnvelope, insertEnvelope, roleGuard, type Guard } from './storage'
import { normalizeApprovalRule } from './internal-approval'
import { insistAccess } from './members'
import { accessCodeWrites, draftDetail, readDraft } from './drafts'
import { chooseReminders } from './reminders'
import { maxExpiryDays } from './expiry'
import type { CommandContext } from './envelopes'
import { accessContext, folderAccess, sharesOf, visibleSql, type TemplateAccess, type TemplateRow } from './template-shares'
import { supplementDefinition, supplementsFromEnvelope, supplementsFromTemplate, templateSupplementWrites, type TemplateSupplementArtifact } from './template-supplements'

/** A role is a place in the routing order with no person yet; `accessCode` says the sender gives that person a code. */
export interface Role { payment?: PaymentRequirement; paymentAuthority?: import('./payment-requirement').PaymentAuthority; providerAuth?: 'identity' | 'voice' | 'knowledge'; sms?: boolean; action?: Exclude<import('./model').Signer['role'],'witness'>;delegates?:number[];unresolvedIdentity?:true; witnesses?: import('./model').WitnessRule; includeWhen?: import('./model').RoutingRule; role: string; order: number; accessCode?: boolean; linkOnly?: boolean; message?: string }
export interface Template { brandId?: string; word?: WordTemplate; source?: {provider:string;account:string;id:string;ownerEmail:string;importedAt:string}; customFields?: import('./envelope-metadata').CustomEnvelopeField[]; consumerDisclosure?: Envelope['consumerDisclosure']; adoptionMethods?: import('./model').AdoptionMethod[]; part11?: Envelope['part11']; documents?: EnvelopeDocument[]; supplements?: Supplement[]; maintenance?: { proposalId: string; by: string; at: string; examples: { id: string; eventHash: string }[] }; approval?: import('./model').ApprovalRule; id: string; title: string; filename: string; originalSha256: string; pageSizes: { width: number; height: number }[]; roles: Role[]; fields: Field[]; expiryDays: number; reminders?: { afterDays: number; everyDays: number }; allowPaper?: boolean; allowReassign?: boolean; subject?: string; message?: string; createdBy: string; createdAt: string; version?: number; updatedAt?: string; tags?: string[] }
/** TMPL-003: a template stored before versions is version 1. */
const versionOf = (template: Template) => template.version ?? 1
const day = 86_400_000
const optional = (value: unknown, label: string, max: number) => value === undefined || value === '' ? undefined : text(value, label, max)

/** ADMIN-002: update both owner representations without changing the template version or its folder. */
export async function templateTransferWrites(env: Env, from: string, to: string, actor: string, at: string) {
  const db = env.DB, countSql = 'SELECT count(*) AS total FROM iw_templates WHERE created_by=?'
  const count = (await db.prepare(countSql).bind(from).first<number>('total')) ?? 0
  const guard: Guard = { sql: `(${countSql})=?`, values: [from, count] }
  return { count, guard, writes: [
    db.prepare(`INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
      SELECT lower(hex(randomblob(16))),?,?,'template.ownership_transferred','template:'||id,
        json_object('ownerId',created_by),json_object('ownerId',?)
      FROM iw_templates WHERE created_by=?`).bind(at, actor, to, from),
    db.prepare("UPDATE iw_templates SET created_by=?,data=json_set(data,'$.createdBy',?) WHERE created_by=?").bind(to, to, from),
  ] }
}

/** TMPL-002: a template this person reaches with at least `needed`; one they cannot reach at all is not found. */
export async function loadTemplate(env: Env, actor: Actor, templateId: string, needed: Exclude<TemplateAccess, 'none'>) {
  const row = await env.DB.prepare('SELECT id,data,created_by,folder_id FROM iw_templates WHERE id=?').bind(templateId).first<TemplateRow>()
  const access = row ? (await accessContext(env, actor)).templateAccess(row) : 'none'
  insist(row && access !== 'none', 'Template not found.', 404)
  insist(needed === 'use' || access === 'manage' || (needed === 'edit' && access === 'edit'), needed === 'edit' ? 'This template is shared with you to use, not to edit.' : 'Only the template’s maker, an owner or an admin can do that.', 403)
  return { template: JSON.parse(row.data) as Template, row }
}

const sameTemplate = (template: Template): Guard => ({ sql: 'EXISTS(SELECT 1 FROM iw_templates WHERE id=? AND data=?)', values: [template.id, JSON.stringify(template)] })
const unmatchedStage = 'No approved template is available for this deal stage. Ask an administrator to approve and share a template for it.'
type StageApproval = { stage: string; templateId: string; version: number; approvedBy: string; approvedAt: string }
function dealStage(value: unknown) {
  const stage = text(value, 'a deal stage', 100)
  insist(!/[\x00-\x1f\x7f]/.test(stage), 'Use one line for the deal stage.')
  return stage
}

export async function approveTemplateStage(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const { actor } = context
  insist(actor.sessionId && !actor.apiKeyId && !actor.agentId && ['owner', 'admin'].includes(actor.role), 'Only a signed-in owner or admin can approve templates for deal stages.', 403)
  const stage = dealStage(input.stage), key = stage.toLowerCase(), guards = [roleGuard(actor, ['owner', 'admin'])]
  const result = { stage, templateId: null as string | null, version: null as number | null }
  const at = now()
  let approval: StageApproval | null = null
  let write = env.DB.prepare('DELETE FROM iw_template_stages WHERE stage_key=?').bind(key)
  if (input.revoke !== true) {
    const { template } = await loadTemplate(env, actor, text(input.id, 'a template ID'), 'manage')
    const version = versionOf(template)
    insist(input.version === version, 'This template version changed. Reload it before approving the stage.', 409)
    guards.push(sameTemplate(template))
    result.templateId = template.id
    result.version = version
    approval = { stage, templateId: template.id, version, approvedBy: actor.id, approvedAt: at }
    write = env.DB.prepare(`INSERT INTO iw_template_stages (stage_key,stage,template_id,template_version,approved_by,approved_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(stage_key) DO UPDATE SET stage=excluded.stage,template_id=excluded.template_id,
      template_version=excluded.template_version,approved_by=excluded.approved_by,approved_at=excluded.approved_at`)
      .bind(key, stage, template.id, version, actor.id, at)
  }
  const audit = env.DB.prepare(`INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
    SELECT ?,?,?,?,?,(SELECT json_object('stage',stage,'templateId',template_id,'version',template_version,
      'approvedBy',approved_by,'approvedAt',approved_at) FROM iw_template_stages WHERE stage_key=?),?
    WHERE ? IS NOT NULL OR EXISTS(SELECT 1 FROM iw_template_stages WHERE stage_key=?)`)
    .bind(id().replaceAll('-', ''), at, actor.id, approval ? 'template_stage.approved' : 'template_stage.revoked', `template-stage:${key}`,
      key, approval ? JSON.stringify(approval) : null, result.templateId, key)
  await atomic(env.DB, guards, [audit, write, commandWrite(env.DB, actor.id, context.commandId, context.fingerprint, result)])
  return result
}

export async function templateForDealStage(env: Env, actor: Actor, value: unknown) {
  const key = dealStage(value).toLowerCase(), visible = visibleSql(actor)
  const row = await env.DB.prepare(`SELECT s.stage, s.approved_by AS approvedBy, s.approved_at AS approvedAt, t.data
    FROM iw_template_stages s JOIN iw_templates t ON t.id=s.template_id
    WHERE ${visible.sql} AND s.stage_key=${visible.values.length ? '?2' : '?1'}
    AND s.template_version=COALESCE(json_extract(t.data,'$.version'),1)`).bind(...visible.values, key).first<Omit<StageApproval, 'templateId' | 'version'> & { data: string }>()
  insist(row, unmatchedStage, 409)
  const template: Template = JSON.parse(row.data)
  const guard: Guard = {
    sql: 'EXISTS(SELECT 1 FROM iw_template_stages WHERE stage_key=? AND stage=? AND template_id=? AND template_version=? AND approved_by=? AND approved_at=?)',
    values: [key, row.stage, template.id, versionOf(template), row.approvedBy, row.approvedAt],
  }
  return { template, stage: row.stage, guard }
}
/** The folder a new or moved template goes to: none (its maker's personal folder) or a shared folder this person may edit. */
async function targetFolder(env: Env, actor: Actor, value: unknown) {
  if (value === undefined || value === null || value === '') return null
  const folder = await folderAccess(env, actor, text(value, 'a folder ID', 100))
  insist(folder.access === 'edit' || folder.access === 'manage', 'You can put templates only in folders you own or that are shared with you to edit.', 403)
  return folder.id
}
export async function templateBytes(env: Env, template: Template) {
  const rows = (await env.DB.prepare('SELECT part,data FROM iw_template_blobs WHERE template_id=? ORDER BY part').bind(template.id).all<{ part: number; data: number[] | ArrayBuffer }>()).results
  const chunks = rows.map((r, i) => { insist(r.part === i, 'The stored template document is incomplete.', 503); return new Uint8Array(r.data) })
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  insist(await sha256(bytes) === template.originalSha256, 'The stored template document failed its SHA-256 integrity check.', 503)
  return bytes
}

/** The templates this person may use, newest first. */
export async function visibleTemplates(env: Env, actor: Actor) {
  const where = visibleSql(actor)
  return (await env.DB.prepare(`SELECT t.data FROM iw_templates t WHERE ${where.sql} ORDER BY t.created_at DESC`).bind(...where.values).all<{ data: string }>()).results.map(r => JSON.parse(r.data) as Template)
}
/** TMPL-002 `GET /api/inkwell/templates`: the templates this person may use, each with its folder, tags and their access
 * (and who it is shared with, for those who manage it); `q` keeps those whose name or a tag contains it, ignoring case,
 * and `folder` those in one folder (`personal` for the maker's own). Also the folders this person reaches. */
export async function listTemplates(env: Env, actor: Actor, params = new URLSearchParams()) {
  const where = visibleSql(actor), context = await accessContext(env, actor), q = (params.get('q') ?? '').trim().toLowerCase(), folder = params.get('folder')
  const rows = (await env.DB.prepare(`SELECT t.id,t.data,t.created_by,t.folder_id,
    (SELECT json_group_array(s.stage) FROM iw_template_stages s WHERE s.template_id=t.id AND s.template_version=COALESCE(json_extract(t.data,'$.version'),1)) AS stages
    FROM iw_templates t WHERE ${where.sql} ORDER BY t.created_at DESC`).bind(...where.values).all<TemplateRow & { stages: string }>()).results
  const templates = await Promise.all(rows.filter(row => !folder || (folder === 'personal' ? !row.folder_id : row.folder_id === folder)).map(row => ({ row, template: JSON.parse(row.data) as Template })).filter(({ template }) => !q || template.title.toLowerCase().includes(q) || (template.tags ?? []).some(tag => tag.toLowerCase().includes(q))).map(async ({ row, template }) => {
    const access = context.templateAccess(row), named = context.folders.find(f => f.id === row.folder_id)
    const { maintenance, ...definition } = template
    return { ...definition, stages: JSON.parse(row.stages) as string[], ...(template.createdBy === actor.id && maintenance ? { maintenance } : {}), maintenanceAvailable: !template.word && template.createdBy === actor.id, access, folder: row.folder_id ? { id: row.folder_id, name: named?.name ?? 'Shared folder' } : null, ...(access === 'manage' ? { shares: await sharesOf(env, 'template', row.id) } : {}) }
  }))
  const folders = await Promise.all(context.folders.map(async f => ({ ...f, ...(f.access === 'manage' ? { shares: await sharesOf(env, 'folder', f.id) } : {}) })))
  return { templates, folders }
}

/** The prepare screen's PDF, fields and settings, with roles in place of people, validated for a new template or a new
 * version of one. */
async function readTemplate(env: Env, input: Record<string, unknown>, actor:Actor, retained?:{documents:EnvelopeDocument[];read:(index:number)=>Promise<Uint8Array>}, savedMethods?: import('./model').AdoptionMethod[], savedDisclosure?: Envelope['consumerDisclosure'] | null, priorRoles: readonly Role[] = [], priorWord?: Template) {
  insist(input.supplements === undefined, 'Save supplemental documents from an envelope; template edits keep the saved documents.')
  const defaults = await envelopeDefaults(env)
  const source = input.word === undefined ? undefined : wordSource(input.word)
  const word = source ? { filename: source.filename, sha256: await sha256(source.bytes) } : priorWord?.word
  insist(!word || (input.documents === undefined && input.pdfBase64 === undefined && input.fields === undefined), 'Word templates place fields from signing tags in the DOCX and use one document.')
  const title = text(input.title, 'a template name'), filename = word ? wordPdfName(word.filename) : text(input.filename, 'a filename', 240)
  insist(!/[\x00-\x1f/\\]/.test(filename) && filename.toLowerCase().endsWith('.pdf'), 'Choose a PDF filename.')
  insist(!/[\r\n\t]/.test(title), 'Use a single line for the template name.')
  const multiple = await readDocuments(env, input, actor, undefined, retained)
  const bytes = source ? await wordPdf(env, source.bytes, input.merge) : priorWord ? await templateBytes(env, priorWord) : multiple?.bytes ?? fromBase64(input.pdfBase64)
  const parsed = multiple ?? await parsePdf(bytes), { pageSizes } = parsed
  insist(Array.isArray(input.roles) && input.roles.length >= 1 && input.roles.length <= 100, 'Add 1–100 roles in routing order.')
  const roles: Role[] = await Promise.all(input.roles.map(async(value, i) => {
    const raw = object(value), r = raw.linkOnly === undefined && raw.sms === undefined && raw.providerAuth === undefined ? { ...raw, linkOnly: !raw.unresolvedIdentity && defaults.authentication === 'link' } : raw, action = recipientRole(r.action), witnesses = witnessRule(r.witnesses, action), order = r.order === undefined ? i + 1 : r.order, message = optional(r.message, 'the private message', 1000)
    insist(Number.isInteger(order) && (order as number) >= 1 && (order as number) <= 100, 'Give each role a whole-number routing order from 1 to 100.')
    insist(r.accessCode === undefined || typeof r.accessCode === 'boolean', 'Choose whether each role needs an access code.')
    insist(r.sms === undefined || typeof r.sms === 'boolean', 'Choose whether this role verifies an SMS code.')
    insist(!r.sms || !r.linkOnly, 'Choose SMS code or link only, not both.')
    insist(r.linkOnly === undefined || typeof r.linkOnly === 'boolean', 'Choose email code or link only for each role.')
    insist(r.unresolvedIdentity === undefined || r.unresolvedIdentity === true,'Leave the role identity open explicitly.');insist(!r.unresolvedIdentity || !r.sms && !r.linkOnly && !r.accessCode,'An open role uses email verification without an access code.')
    const provider = providerChoice(r); requireProvider(env, provider.providerAuth)
    const label = text(r.role, 'the role name', 100), prior = priorRoles.find(role => role.role === label)
    const payment = parsePaymentRequirement(r.payment === undefined ? prior?.payment : r.payment)
    insist(!payment || action === 'signer', 'A payment requirement belongs to a signer role.')
    if (payment && !samePaymentRequirement(payment, prior?.payment)) insist(r.paymentConsent === true, 'Confirm the payment requirement before saving it.')
    const paymentAuthority=await configurePayment(env,actor,payment,prior?.payment,prior?.paymentAuthority)
    return { ...provider, ...(payment ? { payment,paymentAuthority } : {}), ...(r.delegates===undefined?{}:{delegates:delegatedPlaces(r.delegates)}),...(r.unresolvedIdentity?{unresolvedIdentity:true as const}:{}), ...(r.sms ? {sms:true}:{}), ...(action === 'signer' ? {} : { action: action as Role['action'] }), ...(witnesses ? { witnesses } : {}), ...(r.includeWhen===undefined?{}:{includeWhen:normalizeRoutingRule(r.includeWhen)}), role: label, order: order as number, ...(r.accessCode ? { accessCode: true } : {}), ...(r.linkOnly ? { linkOnly: true } : {}), ...(message ? { message } : {}) }
  }))
  const obligations = (values: readonly Role[]) => JSON.stringify(values.filter(role => role.payment).map(role => ({ role: role.role, payment: parsePaymentRequirement(role.payment) })).sort((a, b) => a.role.localeCompare(b.role)))
  insist(actor.role === 'owner' || actor.role === 'admin' || obligations(roles) === obligations(priorRoles), 'Only an owner or admin can add, change or remove a payment requirement.', 403)
  insist(new Set(roles.map(r => r.role.toLowerCase())).size === roles.length, 'Give each role a different name.')
  const people = roles.map(r => ({ ...r, role: r.action, name: r.role, email: '' })), noSignature = roles.flatMap((r, i) => r.action && r.action !== 'signer' ? [i] : [])
  validateRecipientCount(people, 0)
  const fields = validateFields(word ? await wordTemplateFields(parsed) : documentInputFields(input.fields, multiple?.documents), roles.length, pageSizes.length, [], noSignature)
  validateRoleFields(people, fields);validateDelegationGrants(people);requireDelegationAuthority(people,actor)
  validateDocumentAudience(multiple?.documents,roles.length,0,fields,defaults.hideDocumentsWithoutFields===true)
  documentFields(fields,multiple?.documents,roles.length,false,noSignature,people);validateActionDocuments(people,multiple?.documents)
  validateRouting(roles, fields)
  await validatePdfText(roles.flatMap(person=>person.includeWhen?[person.includeWhen.value]:[]))
  await validatePrefilledFields(fields)
  insist(roles.every((r, i) => (r.action && r.action !== 'signer') || fields.some(f => f.signer === i && f.type === 'signature')), 'Place at least one signature field for every role.')
  const expiryDays = input.expiryDays === undefined ? defaults.expiryDays : input.expiryDays
  insist(Number.isInteger(expiryDays) && (expiryDays as number) >= 1 && (expiryDays as number) <= maxExpiryDays, `Set the expiry from 1 to ${maxExpiryDays} whole days.`)
  for (const key of ['allowPaperSigning', 'allowReassignment']) insist(input[key] === undefined || typeof input[key] === 'boolean', 'Choose each option with true or false.')
  const reminders = chooseReminders(input.reminders === undefined ? defaults.reminders : input.reminders), subject = optional(input.subject, 'the email subject', 200), message = optional(input.message, 'the message', 2000)
  insist(!subject || !/[\r\n\t]/.test(subject), 'Use a single line for the email subject.')
  // TMPL-002: up to 10 tags of 1-40 characters, for search.
  insist(input.tags === undefined || (Array.isArray(input.tags) && input.tags.length <= 10), 'Add at most 10 tags.')
  const tags = [...new Set(((input.tags ?? []) as unknown[]).map(tag => text(tag, 'a tag', 40)))]
  await validatePdfText([title, ...roles.map(r => r.role)])
  // ROUTE-004: the template's internal approval rule, saved with this version.
  const approval = await normalizeApprovalRule(env, input.approval)
  const consumerDisclosure = savedDisclosure !== undefined ? savedDisclosure : defaults.disclosureText ? { version: defaults.version, text: defaults.disclosureText, actor: defaults.actor!, at: defaults.at! } : undefined
  const definition = { ...(word ? { word } : {}), customFields:customEnvelopeFields(input.customFields,[],true), ...(consumerDisclosure ? {consumerDisclosure:structuredClone(consumerDisclosure)} : {}), adoptionMethods: structuredClone<import('./model').AdoptionMethod[]>(savedMethods ?? defaults.adoptionMethods ?? ['typed','drawn','uploaded']), ...(multiple?{documents:multiple.documents}:{}), ...(approval ? { approval } : {}), title, ...(tags.length ? { tags } : {}), filename, originalSha256: await sha256(bytes), pageSizes, roles, fields, expiryDays: expiryDays as number, ...(reminders ? { reminders } : {}), ...(input.allowPaperSigning ? { allowPaper: true } : {}), ...((input.allowReassignment ?? defaults.allowReassignment) ? { allowReassign: true } : {}), ...(subject ? { subject } : {}), ...(message ? { message } : {}) }
  return { definition, bytes, originals:multiple?.originals, wordBytes: source?.bytes }
}
const blobInserts = (env: Env, templateId: string, bytes: Uint8Array) => { const parts: D1PreparedStatement[] = []; for (let offset = 0; offset < bytes.length; offset += 64 * 1024) parts.push(env.DB.prepare('INSERT INTO iw_template_blobs(template_id,part,data) VALUES(?,?,?)').bind(templateId, parts.length, bytes.slice(offset, offset + 64 * 1024).buffer)); return parts }
async function samplePdfWrites(env: Env, templateId: string, bytes: Uint8Array) {
  const upload = await stageBytes(env, bytes)
  return [
    env.DB.prepare('INSERT INTO iw_template_blobs(template_id,part,data) SELECT ?,part,data FROM iw_blob_staging WHERE id=?').bind(templateId, upload),
    env.DB.prepare('DELETE FROM iw_blob_staging WHERE id=?').bind(upload),
  ]
}
async function insertTemplate(env: Env, context: CommandContext, input: Record<string, unknown>, extra: Record<string, unknown> = {}, custody?: { artifacts: TemplateSupplementArtifact[]; guard: Guard; source?:Envelope }) {
  const guards = await adHocPreparationGuard(env,context.actor)
  const { definition, bytes, originals, wordBytes } = await readTemplate(env, input, context.actor,custody?.source?.documents?{documents:custody.source.documents,read:i=>readBlob(env.DB,custody.source!.id,`document-${i}`,custody.source!.documents![i].sha256)}:undefined, custody?.source?.adoptionMethods ?? (custody?.source ? ['typed','drawn','uploaded'] : undefined), custody?.source ? custody.source.consumerDisclosure ?? null : undefined, custody?.source ? (input.roles as Role[]).map((role, index) => ({ ...role, payment: custody.source!.signers.filter(signer => !signer.removedAt && signer.witnessFor === undefined)[index]?.payment,paymentAuthority:custody.source!.signers.filter(signer => !signer.removedAt && signer.witnessFor === undefined)[index]?.paymentAuthority })) : undefined), template: Template = { id: id(), ...definition, createdBy: context.actor.id, createdAt: now(), version: 1, ...(custody?.source?.part11?{part11:structuredClone(custody.source.part11)}:{}), ...(custody?.artifacts.length ? { supplements: custody.artifacts.map(a => a.supplement) } : {}) }
  const folder = await targetFolder(env, context.actor, input.folderId), result = { id: template.id, version: 1, ...extra }
  await atomic(env.DB, [roleGuard(context.actor), ...guards, ...(custody ? [custody.guard] : [])], [env.DB.prepare('INSERT INTO iw_templates(id,created_by,created_at,data,folder_id) VALUES(?,?,?,?,?)').bind(template.id, template.createdBy, template.createdAt, JSON.stringify(template), folder), ...(wordBytes ? await samplePdfWrites(env, template.id, bytes) : blobInserts(env, template.id, bytes)), ...(wordBytes ? await wordTemplateWrites(env, template.id, wordBytes) : []), ...await templateDocumentWrites(env,template.id,originals),...consumedUploadWrites(env,input), ...(custody?.artifacts ?? []).flatMap(a => templateSupplementWrites(env.DB, template.id, a.supplement.id, a.bytes)), commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result)])
  return result
}
/** `template.save`: a new template, version 1. */
export const saveTemplate = (env: Env, context: CommandContext, input: Record<string, unknown>) => insertTemplate(env, context, input)

/** Brand assignments are template revisions and use the same custody and send fences as other edits. */
export async function assignTemplateBrand(env: Env, context: CommandContext, input: Record<string, unknown>) {
  insist(context.actor.role === 'owner' || context.actor.role === 'admin', 'Only an owner or admin can assign signing brands.', 403)
  const { template, row } = await loadTemplate(env, context.actor, text(input.id, 'a template ID'), 'manage')
  const version = versionOf(template)
  insist(input.version === version, 'This template changed. Refresh and try again.', 409)
  const selected = input.brandId === null ? undefined : await loadSigningBrand(env, text(input.brandId, 'a brand ID', 100))
  const brandId = selected?.brand.id
  const changed = brandId !== template.brandId, at = now()
  const result = { id: template.id, version: changed ? version + 1 : version }
  const writes = [commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result)]
  if (changed) {
    const after = { ...template, brandId, version: result.version, updatedAt: at }
    writes.push(
      env.DB.prepare('UPDATE iw_templates SET data=? WHERE id=?').bind(JSON.stringify(after), template.id),
      env.DB.prepare('INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json) VALUES(?,?,?,?,?,?,?)')
        .bind(id().replaceAll('-', ''), at, context.actor.id, 'template.brand_assigned', `template:${template.id}`,
          JSON.stringify({ brandId: template.brandId ?? null }), JSON.stringify({ brandId: brandId ?? null })),
    )
  }
  await atomic(env.DB, [
    roleGuard(context.actor, ['owner', 'admin']),
    { sql: 'EXISTS(SELECT 1 FROM iw_templates WHERE id=? AND data=?)', values: [template.id, row.data] },
    ...(selected ? [selected.guard] : []),
  ], writes)
  return result
}

/** TMPL-003 `template.update`: an edit is the template's next version. Envelopes already sent keep their own bytes,
 * fields and settings and name the version they came from, so nothing sent changes. */
export async function updateTemplate(env: Env, context: CommandContext, input: Record<string, unknown>, review?: { version: number; maintenance: NonNullable<Template['maintenance']>; guards: Guard[] }) {
  const guards = await adHocPreparationGuard(env,context.actor)
  const { template: before, row } = await loadTemplate(env, context.actor, text(input.id, 'a template ID'), 'edit')
  insist(input.word === undefined || before.word, 'Create a new template to use a Word source.')
  const { definition, bytes, originals, wordBytes } = await readTemplate(env, {...input, roles: Array.isArray(input.roles) ? input.roles.map(value => { const role = object(value), prior = before.roles.find(r => r.role === role.role); return prior && role.linkOnly === undefined && role.sms === undefined && role.providerAuth === undefined ? { ...role, linkOnly: Boolean(prior.linkOnly), sms: Boolean(prior.sms), providerAuth: prior.providerAuth } : role }) : input.roles, allowReassignment: input.allowReassignment ?? Boolean(before.allowReassign), ...(before.documents&&input.documents===undefined?{documents:before.documents.map((d,i)=>({existing:i,mode:d.mode,...(d.visibleTo?{visibleTo:d.visibleTo}:{})}))}:{})},context.actor,before.documents?{documents:before.documents,read:i=>templateOriginal(env,before,i)}:undefined, before.adoptionMethods ?? ['typed','drawn','uploaded'], before.consumerDisclosure ?? null, before.roles, before.word ? before : undefined)
  insist(!before.part11 || !definition.allowPaper, 'Paper signing is unavailable in this unvalidated electronic profile.',409)
  if (review) insist(before.createdBy === context.actor.id && versionOf(before) === review.version, 'This suggestion changed. Review it again before publishing.', 409)
  const after: Template = { ...(before.brandId ? { brandId: before.brandId } : {}), ...(before.part11?{part11:structuredClone(before.part11)}:{}), ...(before.supplements?.length ? { supplements: before.supplements.map(supplementDefinition) } : {}), ...(review ? { maintenance: review.maintenance } : {}), ...definition, id: before.id, createdBy: before.createdBy, createdAt: before.createdAt, version: versionOf(before) + 1, updatedAt: now() }
  // TMPL-002: without `folderId` the template stays where it is; moving it is for those who manage it.
  const moving = input.folderId !== undefined && (input.folderId || null) !== row.folder_id
  if (moving) await loadTemplate(env, context.actor, before.id, 'manage')
  const folder = moving ? await targetFolder(env, context.actor, input.folderId) : row.folder_id, result = { id: after.id, version: after.version }
  const edit = visibleSql(context.actor, 'edit')
  const currentTemplate: Guard = {
    sql: `EXISTS(SELECT 1 FROM iw_templates t WHERE t.id=? AND t.data=? AND t.folder_id IS ? AND ${edit.sql.replaceAll('?1', '?')})`,
    values: [before.id, row.data, row.folder_id, ...Array.from(edit.sql.matchAll(/\?1/g), () => context.actor.id)],
  }
  await atomic(env.DB, [roleGuard(context.actor), ...guards, ...(review?.guards ?? []), currentTemplate], [env.DB.prepare('UPDATE iw_templates SET data=?,folder_id=? WHERE id=?').bind(JSON.stringify(after), folder, after.id), ...(before.word && !wordBytes ? [] : [env.DB.prepare('DELETE FROM iw_template_blobs WHERE template_id=?').bind(after.id), ...(wordBytes ? await samplePdfWrites(env, after.id, bytes) : blobInserts(env, after.id, bytes))]), ...(wordBytes ? await wordTemplateWrites(env, after.id, wordBytes) : []), env.DB.prepare('DELETE FROM iw_template_document_blobs WHERE template_id=?').bind(after.id),...await templateDocumentWrites(env,after.id,originals),...consumedUploadWrites(env,input), commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result)])
  return result
}

/** TMPL-003 `template.from_envelope`: a new template from an envelope this person may read: its original PDF, its
 * recipients (not removed ones) as roles in the same order with their access-code setting and private message, their
 * fields, and its subject, message, reminders, expiry length and options. Roles keep the names of the template the
 * envelope came from; other recipients become Signer 1, Signer 2 and so on. */
export async function templateFromEnvelope(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const candidate=await getEnvelope(env.DB,text(input.id,'an envelope ID'));insist(!candidate.testMode,'Test-mode records cannot become production templates.',409)
  const envelope: Envelope = await getEnvelope(env.DB, text(input.id, 'an envelope ID'))
  await insistAccess(env, context.actor, envelope, 'view')
  insist(!envelope.imported, 'Only a native envelope can be saved as a template.', 409)
  const [bytes, artifacts] = await Promise.all([readBlob(env.DB, envelope.id, 'original', envelope.originalSha256), supplementsFromEnvelope(env, envelope)]), kept = envelope.signers.flatMap((s, i) => s.removedAt || s.witnessFor !== undefined ? [] : [i])
  const names = (envelope.events.find(e => e.action === 'envelope.prepared')?.detail.template as { roles?: string[] } | undefined)?.roles ?? []
  const days = Math.min(maxExpiryDays, Math.max(1, Math.round((Date.parse(envelope.expiresAt) - Date.parse(envelope.createdAt)) / day)))
  return insertTemplate(env, context, { tags:envelope.tags,customFields:envelope.customFields, ...(envelope.documents?{documents:remapSignerAudience(envelope.documents,kept)!.map((d,i)=>({existing:i,mode:d.mode,...(d.visibleTo?{visibleTo:{...d.visibleTo,copies:[]}}:{})}))}:{}), title: input.title === undefined ? envelope.title : input.title, filename: envelope.filename, pdfBase64: base64(bytes), roles: kept.map((i, k) => ({...(envelope.signers[i].payment ? { payment: structuredClone(envelope.signers[i].payment), paymentConsent: true } : {}),...copiedDelegation(envelope,kept,i), ...(envelope.signers[i].role && envelope.signers[i].role !== 'signer' ? { action: envelope.signers[i].role } : {}), ...(envelope.signers[i].witnesses ? { witnesses: structuredClone(envelope.signers[i].witnesses) } : {}), ...(envelope.signers[i].includeWhen?{includeWhen:envelope.signers[i].includeWhen}:{}), role: names.filter(n=>n===names[i]).length > 1 ? `${names[i]} (order ${envelope.signers[i].order ?? i+1})` : names[i] ?? `Signer ${k + 1}`, order: envelope.signers[i].order ?? i + 1, ...(envelope.signers[i].accessCode ? { accessCode: true } : {}), providerAuth: envelope.signers[i].providerAuth, linkOnly: Boolean(envelope.signers[i].linkOnly), ...(envelope.signers[i].sms ? {sms:true}:{}), ...(envelope.signers[i].message ? { message: envelope.signers[i].message } : {}) })), fields: envelope.fields.filter(f => kept.includes(f.signer)).map(f => ({ ...f, signer: kept.indexOf(f.signer) })), expiryDays: days, reminders: envelope.reminders ?? null, ...(envelope.allowPaper ? { allowPaperSigning: true } : {}), allowReassignment: Boolean(envelope.allowReassign), ...(envelope.subject ? { subject: envelope.subject } : {}), ...(envelope.message ? { message: envelope.message } : {}), ...(envelope.approvalRule ? { approval: envelope.approvalRule } : {}) }, { fromEnvelope: envelope.id }, { artifacts, source:envelope, guard: { sql: 'EXISTS(SELECT 1 FROM iw_envelopes WHERE id=? AND version=?)', values: [envelope.id, envelope.version] } })
}

/** The template's current PDF, for its edit screen. */
export async function templateDocument(env: Env, actor: Actor, templateId: string) { const { template } = await loadTemplate(env, actor, templateId, 'use'); return download(await templateBytes(env, template), template.filename) }

export async function removeTemplate(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const { template } = await loadTemplate(env, context.actor, text(input.id, 'a template ID'), 'manage'), result = { id: template.id, removed: true }
  await atomic(env.DB, [roleGuard(context.actor)], [env.DB.prepare("DELETE FROM iw_template_shares WHERE subject='template' AND subject_id=?").bind(template.id), env.DB.prepare('DELETE FROM iw_template_blobs WHERE template_id=?').bind(template.id), env.DB.prepare('DELETE FROM iw_template_supplement_blobs WHERE template_id=?').bind(template.id), env.DB.prepare('DELETE FROM iw_template_document_blobs WHERE template_id=?').bind(template.id), env.DB.prepare('DELETE FROM iw_templates WHERE id=?').bind(template.id), commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result)])
  return result
}

const base64 = (bytes: Uint8Array) => { let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(binary) }

/** `template.use`: one person per role, in the template's order; everything else comes from the template. The envelope is
 * a draft validated by the same rules as one prepared by hand, and records the template it came from. */
export async function useTemplate(env: Env, context: CommandContext, input: Record<string, unknown>, release=false, preview=false) {
  const { template } = await loadTemplate(env, context.actor, text(input.id, 'a template ID'), 'use')
  insist(input.expectedVersion === undefined || input.expectedVersion === versionOf(template), 'The template version changed. Review the approved template again.', 409)
  insist(!template.word || !release, 'Prepare a draft and review the generated PDF before sending a Word template.', 409)
  insist(template.word || input.merge === undefined, 'Merge values require a Word template.')
  let [bytes, artifacts] = await Promise.all([
    template.word ? wordPdf(env, await readWordTemplate(env, template.id, template.word), input.merge) : templateBytes(env, template),
    supplementsFromTemplate(env, template),
  ])
  const fields = template.word ? await wordTemplateFields(await parsePdf(bytes), template.fields) : template.fields
  let testDocuments:Uint8Array[]|undefined,preparedDocuments=template.documents
  if(context.actor.testMode){
    if(template.documents){bytes=await watermark(bytes);testDocuments=await Promise.all(template.documents.map(async(_,i)=>watermark(await templateOriginal(env,template,i))));preparedDocuments=await Promise.all(template.documents.map(async(d,i)=>({...d,sha256:await sha256(testDocuments![i]),bytes:testDocuments![i].length})))}
    artifacts=await Promise.all(artifacts.map(async a=>{const bytes=await watermark(a.bytes);return {...a,bytes,supplement:{...a.supplement,sha256:await sha256(bytes),bytes:bytes.length}}}))
  }
  insist(Array.isArray(input.recipients) && input.recipients.length === template.roles.length, `Name one person for each of the template’s ${template.roles.length} roles.`)
  const signers = template.roles.map((role, i) => {
    const person = object((input.recipients as unknown[])[i]), code = person.accessCode === undefined || person.accessCode === '' ? undefined : person.accessCode
    insist(!role.accessCode || code !== undefined, `Enter the access code for the ${role.role} role.`)
    insist(role.accessCode || code === undefined, `The ${role.role} role does not use an access code.`)
    // ROUTE-005: a role may be filled by a signing group instead of a person.
    return { ...(role.payment ? { payment: structuredClone(role.payment), paymentConsent: true } : {}), ...(role.delegates?{delegates:role.delegates}:{}),...(role.unresolvedIdentity?{unresolvedIdentity:true as const}:{}), ...(role.providerAuth ? {providerAuth:role.providerAuth,...(role.providerAuth==='voice'?{phone:person.phone}:{})}:{}), ...(role.sms ? {sms:true,phone:person.phone}:{}), ...(role.action ? { role: role.action } : {}), ...(role.witnesses ? { witnesses: structuredClone(role.witnesses) } : {}), ...(role.includeWhen?{includeWhen:role.includeWhen}:{}), ...(role.unresolvedIdentity?{name:'',email:''}:person.group === undefined ? { name: person.name, email: person.email } : { group: person.group }), order: role.order, linkOnly: Boolean(role.linkOnly), ...(code === undefined ? {} : { accessCode: code }), ...(role.message ? { message: role.message } : {}) }
  })
  const createdAt = now()
  for(const [i] of (template.documents??[]).entries())await verifyTemplateDocument(env,template,i)
  const { draft, accessCodes, bytes:preparedBytes } = await readDraft(env, { tags:template.tags,customFields:customEnvelopeFields(input.customFields,template.customFields),title: template.title, filename: template.filename, pdfBase64: template.word ? undefined : base64(bytes), signers, fields: applyPrefillPayload(fields, input.prefill), expiresAt: new Date(Date.parse(createdAt) + template.expiryDays * day).toISOString(), reminders: template.reminders ?? null, ...(template.allowPaper ? { allowPaperSigning: true } : {}), allowReassignment: Boolean(template.allowReassign), ...(template.subject ? { subject: template.subject } : {}), ...(template.message ? { message: template.message } : {}) }, createdAt,undefined,context.actor,preparedDocuments?{bytes,documents:preparedDocuments}:undefined, template.adoptionMethods ?? ['typed','drawn','uploaded'], template.consumerDisclosure ?? null, template.roles.map(role => ({payment:role.payment,paymentAuthority:role.paymentAuthority})), template.word ? bytes : undefined)
  if(preview)return {id:"preview",template:template.id}
  const branding = template.brandId ? await loadSigningBrand(env, template.brandId) : undefined
  const from = { id: template.id, title: template.title, version: versionOf(template), ...(template.word ? { wordSourceSha256: template.word.sha256 } : {}) }
  const envelope:Envelope = { ...(context.actor.testMode?{testMode:true as const}:{}),id: id(), version: 1, status: 'prepared' as const, createdAt, createdBy: context.actor.id, ...draft, ...(branding ? { brand: branding.brand } : {}), ...(template.part11?{part11:structuredClone(template.part11)}:{}), ...(artifacts.length ? { supplements: artifacts.map(a => a.supplement) } : {}), template: from, ...(template.approval ? { approvalRule: template.approval } : {}), events: [] }
  if(context.crm)await context.crm.prepare(envelope)
  if(context.bulk){const {writes,...bulkBatch}=context.bulk;Object.assign(envelope,{bulkBatch})}
  if(context.form){Object.assign(envelope,{formSubmission:context.form.submission,...(context.form.origin?{sendOrigin:context.form.origin}:{sendHold:{at:createdAt}})})}
  await appendEvent(envelope, 'envelope.prepared', apiCommandActor(context.actor), { ...draftDetail(draft), ...(context.actor.testMode?{testMode:true}:{}),...(context.bulk?{bulkBatch:envelope.bulkBatch}:{}), ...(context.form?{formSubmission:context.form.submission,sendOrigin:context.form.origin??null}:{}), ...(envelope.part11?{part11:envelope.part11}:{}), ...(envelope.supplements ? { supplements: envelope.supplements } : {}), template: { ...from, roles: template.roles.map(r => r.role) } })
  const result = { id: envelope.id, template: template.id }
  const visible=visibleSql(context.actor),repeated=visible.sql.match(/\?1/g)?.length??0
  const guards:Guard[]=[{sql:`EXISTS(SELECT 1 FROM iw_templates t WHERE t.id=? AND t.data=? AND ${visible.sql.replaceAll('?1','?')})`,values:[template.id,JSON.stringify(template),...(repeated?Array.from({length:repeated},()=>context.actor.id):visible.values)]}]
  if (branding) guards.push(branding.guard)
  const writes=[...(context.crm?await context.crm.writes(envelope):[]),...(context.bulk?context.bulk.writes(envelope):[]),...(context.form?await context.form.writes(envelope):[]),...await stagedBlobWrites(env,envelope.id,'original',preparedBytes),...(testDocuments?(await Promise.all(testDocuments.map((b,i)=>stagedBlobWrites(env,envelope.id,`document-${i}`,b)))).flat():(template.documents??[]).map((_,i)=>env.DB.prepare('INSERT INTO iw_blobs(envelope_id,kind,part,data) SELECT ?,?,part,data FROM iw_template_document_blobs WHERE template_id=? AND document=?').bind(envelope.id,`document-${i}`,template.id,i))),...artifacts.flatMap(a=>blobWrites(env.DB,envelope.id,`supplement-${a.supplement.id}`,a.bytes)),...await accessCodeWrites(env,envelope.id,accessCodes)]
  if (context.preparedWrites) writes.push(...await context.preparedWrites(envelope))
  if(release)return approvePreparedEnvelope(env,{...context,guards:[...(context.guards??[]),...guards]},{...input,id:envelope.id},envelope,writes)
  await insertEnvelope(env.DB,envelope,context.actor,[...writes,commandWrite(env.DB,apiCommandActor(context.actor),context.commandId,context.fingerprint,result)],[...(context.guards??[]),...guards])
  await readBlob(env.DB, envelope.id, 'original', envelope.originalSha256)
  return result
}

/** Validate provider-mapped roles and fields with the native template rules before custody. */
export const importedTemplateDefinition = readTemplate
