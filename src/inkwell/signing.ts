import { brandAppearance } from './brands'
import { handoffHold, verifyCompletedRevision } from './approved-revision'
import { signingPaymentProof, requirePaidSignature } from './payments'
import { filingWrites } from './filing'
import { onboardingCompletionWrite } from './onboarding-tasks'
import {delegationView} from './recipient-delegation'
import { isViewRole, recordRecipientOpening } from './recipient-views'
import { visibleDocumentIndexes } from './document-visibility'
import { maskedMobile } from './sms'
import { activateWitnesses, declineWitness, witnessDocument, witnessView } from './witnesses'
import { canSeeDocument, recipientPages, recipientDocuments, recipientFields as scopedFields, recipientPdf, recipientArtifact } from './document-visibility'
import { signatureProof } from './compliance/part11'
import { documentFields, executedDocuments, stagedBlobWrites } from './documents'
import { recordFollowupView } from './followup-views'
import { freeFormProgress, placedFields, signingValuesRecord } from './freeform-fields'
import { requireSupplements, supplementStatus } from './supplements'
import { stampEvidence } from './stamp-evidence.mjs'
import { MAX_STAMP_VALUE } from './stamp-value'
import { resolveCopyRouting, resolveRouting, routeSettled } from './routing'
import { visibleFields, resolveFieldValues, requiredField } from './field-rules'
import { assertLockedValues, recipientFields } from './prefill'
import { hostedCredential } from './in-person'
import { Refusal, accessCodeHash, party, placeRows, placeRowsSql, rowPlace, type Signer, active, appendEvent, canonical, clientEvidence, type Client, currentSigners, routingOrder, insist, now, object, randomCode, secret, sha256, text, type Envelope, type Env } from './model'
import { commitEnvelope, commandWrite, getEnvelope, previousCommand, type Guard } from './storage'
import { blobWrites, download, readBlob } from './blobs'
import { signedPdf, validatePdfText, validateSigningValues } from './pdf'
import { certificatePdf } from './certificate'
import { pdfSealer } from './pdf-seal'
import { dispatchMail, invitationWrite, mailWrite, noticeWrite } from './mail'
import { mailSuppressed } from './manual-invitations'
import { envelopeArtifact } from './envelopes'
import { disclosureFor, recipientLanguage } from './disclosure'
import { disclosureConsent, isSigningLanguage, recipientDisclosureConsent, signatureConsent, type SigningLanguage } from './signing-language'
import { completedCopyRecipients, completedCopyWrites } from './completed-copies'
import { savedSignature, saveSignatureWrite, sessionMember } from './saved-marks'
import { markKind, parseAdoption, sameMark } from './marks'
import { signingDay, signingZones } from './business-fields'
import { sealLink } from './links'
import { memberLinkWrites } from './signing-groups'
/** ROUTE-005: which group member acted, in an event's detail. */
const memberDetail=(context: SigningContext)=>context.recipient.member===undefined?{}:{member:context.recipient.member}
/** `signer` is the routing place; `row` is the iw_signers row, a group member's own (ROUTE-005) with `member` set. */
interface Recipient { envelope_id:string;signer:number;row:number;member?:number;token_hash:string;code_hash:string|null;code_expires:number|null;code_attempts:number;code_sent_at:number|null;code_generation:number;code_channel:'email'|'sms';session_hash:string|null;session_expires:number|null;access_hash:string|null;access_attempts:number|null;access_passed_token:string|null;progress:string|null }
export interface SigningContext { recipient:Recipient; envelope:Envelope; token:string; verified:boolean; client:Client }
const cookieName='inkwell_signer'
export async function signingContext(env: Env, token: string, request: Request):Promise<SigningContext> { insist(/^[a-f0-9]{64}$/.test(token),'Signing invitation not found.',404);const recipient=await env.DB.prepare('SELECT s.*,a.code_hash AS access_hash,a.attempts AS access_attempts,a.passed_token AS access_passed_token FROM iw_signers s LEFT JOIN iw_access_codes a ON a.envelope_id=s.envelope_id AND a.signer=s.signer WHERE s.token_hash=?').bind(await sha256(token)).first<Recipient>();insist(recipient,'Signing invitation not found.',404);const {place,member}=rowPlace(recipient.signer);recipient.row=recipient.signer;recipient.signer=place;if(member!==undefined)recipient.member=member;const envelope=await getEnvelope(env.DB,recipient.envelope_id);insist(!envelope.testMode,'Test-mode envelopes are non-binding and cannot collect real signatures.',409);insist(!envelope.signers[recipient.signer].unresolvedIdentity,'This recipient has not been named yet.',409);insist(envelope.signers[recipient.signer].routeResult?.state!=='skipped','This recipient was skipped by routing.',409);const cookie=request.headers.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);const hosted=hostedCredential(request, env)?.split('.');const credential=envelope.signers[recipient.signer]?.inPerson?(hosted?.[0]===token?hosted[1]:undefined):cookie;const verified=Boolean(credential&&recipient.session_hash&&recipient.session_expires&&recipient.session_expires>Date.now()&&await sha256(credential!)===recipient.session_hash);return{recipient,envelope,token,verified,client:clientEvidence(request)} }
/** ROUTE-005: the person on this link: the signer, or for a group member that member with their own disclosure agreement. */
export function recipientOf(context: SigningContext): Signer { const s=context.envelope.signers[context.recipient.signer],m=context.recipient.member;if(m===undefined||!s.group)return s;const {disclosure:_,signingLanguage,...place}=s,member=s.group.members[m];return{...place,name:member.name,email:member.email,...(s.group.signedBy===m?{signingLanguage}:{}),...(member.disclosure?{disclosure:member.disclosure}:{})} }
/** ROUTE-005: once one member signed for the group, the others' links show who did and when. */
function groupView(envelope: Envelope, signer: number, member?: number) { const g=envelope.signers[signer].group;if(!g)return{};const by=g.signedBy===undefined?undefined:g.members[g.signedBy];return{group:{name:g.name,...(by?{signedBy:{name:by.name,at:envelope.signers[signer].signedAt,byYou:g.signedBy===member}}:{})}} }
export function turn(context: SigningContext, allowCompleted=false) { if(allowCompleted&&context.envelope.status==='completed'&&!context.envelope.imported)return;active(context.envelope);insist(currentSigners(context.envelope).includes(context.recipient.signer)&&(allowCompleted||!context.envelope.signers[context.recipient.signer].signedAt&&!context.envelope.signers[context.recipient.signer].completedAt),'This invitation is waiting for an earlier signer, or you have already signed.',409) }
export function liveGuard(context: SigningContext, completed=false): Guard { return {sql:`EXISTS(SELECT 1 FROM iw_envelopes WHERE id=? AND version=? AND (json_extract(data,'$.status')='awaiting_signature' AND json_extract(data,'$.expiresAt')>?${completed?" OR json_extract(data,'$.status')='completed'":''}))`,values:[context.envelope.id,context.envelope.version,now()]} }
/** IDV-003: a recipient with an access code enters it on this link before any email or sender code, so before the
 * document. Five wrong entries lock the recipient; a reissued link asks again. With no stored code it never opens. */
const accessLimit=5
function accessState(context: SigningContext) { const r=context.recipient,required=Boolean(context.envelope.signers[r.signer]?.accessCode);return{required,passed:!required||Boolean(r.access_hash&&r.access_passed_token===r.token_hash),locked:required&&(!r.access_hash||(r.access_attempts??0)>=accessLimit)} }
export function accessGate(context: SigningContext) { const access=accessState(context);insist(access.passed,access.locked?'This invitation is locked after too many incorrect access codes. Contact the sender.':'Enter the access code from the sender first.',access.locked?423:403) }
export async function enterAccessCode(env: Env, context: SigningContext, input:Record<string,unknown>) { turn(context,true);const r=context.recipient,access=accessState(context);insist(access.required,'This invitation has no access code.',409);if(access.passed)return{ok:true};insist(!access.locked,'This invitation is locked after too many incorrect access codes. Contact the sender.',423);const code=text(input.accessCode,'the access code',32),correct=await accessCodeHash(env,r.envelope_id,r.signer,code)===r.access_hash,attempts=(r.access_attempts??0)+(correct?0:1),after=structuredClone(context.envelope),actor=`signer:${r.signer+1}`;await appendEvent(after,correct?'signer.access_code_verified':'signer.access_code_rejected',actor,{signer:r.signer,...(correct?{}:{attempt:attempts}),...context.client});if(attempts>=accessLimit)await appendEvent(after,'signer.access_locked',actor,{signer:r.signer,attempts});await commitEnvelope(env,context.envelope,after,null,[correct?env.DB.prepare('UPDATE iw_access_codes SET passed_token=? WHERE envelope_id=? AND signer=?').bind(r.token_hash,r.envelope_id,r.signer):env.DB.prepare('UPDATE iw_access_codes SET attempts=attempts+1 WHERE envelope_id=? AND signer=?').bind(r.envelope_id,r.signer)],[liveGuard(context,true),{sql:'EXISTS(SELECT 1 FROM iw_access_codes a JOIN iw_signers s ON s.envelope_id=a.envelope_id AND s.signer=a.signer WHERE a.envelope_id=? AND a.signer=? AND a.attempts=? AND s.token_hash=?)',values:[r.envelope_id,r.signer,r.access_attempts,r.token_hash]}]);insist(correct,attempts>=accessLimit?'Too many incorrect access codes. This invitation is now locked; contact the sender.':`The access code is incorrect. ${accessLimit-attempts} ${accessLimit-attempts===1?'attempt remains':'attempts remain'}.`,attempts>=accessLimit?423:401);return{ok:true} }
export function signingView(context: SigningContext, requestedLanguage?: string) { const {envelope,recipient,verified}=context;const signer=recipientOf(context),current=envelope.status==='awaiting_signature'?currentSigners(envelope):[],expired=['prepared','awaiting_signature'].includes(envelope.status)&&Date.parse(envelope.expiresAt)<=Date.now();const [local,domain]=signer.email.split('@');const language=isSigningLanguage(requestedLanguage)?requestedLanguage:recipientLanguage(signer),access=accessState(context),disclosure=disclosureFor(signer,envelope.consumerDisclosure,language),show=verified&&access.passed&&!expired&&!['voided','declined','prepared','expired'].includes(envelope.status)&&Boolean(signer.disclosure?.version===disclosure.version||signer.signedAt),saved=envelope.freeForm&&show&&current.includes(recipient.signer)?freeFormProgress(recipient.progress):{fields:[],values:{}},own=envelope.freeForm&&!signer.signedAt?saved.fields:envelope.fields.filter(f=>f.signer===recipient.signer);return{language,...(envelope.brand?{brand:brandAppearance(envelope.brand)}:{}),...witnessView(context),...(show&&current.includes(recipient.signer)&&['specify_recipients','editor'].includes(signer.role??'')?{delegation:delegationView(envelope,recipient.signer)}:{}),...(show&&envelope.part11?{part11:true}:{}),...(envelope.freeForm?{freeForm:true,freeFormSetting:show?envelope.freeFormSetting:undefined,signedFields:show?scopedFields(envelope,recipient.signer,envelope.fields.filter(f=>envelope.signers[f.signer]?.signedAt)):[]}:{}),...(show&&signer.payment?{payment:{requirement:signer.payment,buyer:signer.paymentAuthority?.buyer,requirementVersion:signer.paymentAuthority?.version,...(signer.paymentReceipt?{outcome:signer.paymentReceipt.outcome,reference:signer.paymentReceipt.reference}:{})}}:{}),adoptionMethods:envelope.adoptionMethods,title:envelope.title,...(show&&envelope.documents?{documents:recipientDocuments(envelope,recipient.signer)}:{}),...(signer.inPerson?{inPerson:true}:{}),status:expired?'expired':envelope.status,verified,...(access.required?{access}:{}),signer:{name:signer.name,email:verified?signer.email:`${local.slice(0,1)}***@${domain}`},signerIndex:recipient.signer,...groupView(envelope,recipient.signer,recipient.member),...(signer.providerAuth?{providerAuth:signer.providerAuth,...(signer.phone?{phone:maskedMobile(signer.phone)}:{})}:{}),...(signer.sms?{sms:true,phone:maskedMobile(signer.phone!)}:{}),...(signer.linkOnly?{linkOnly:true}:{}),...(verified?{message:envelope.message,privateMessage:signer.message}:{}),signedAt:signer.signedAt??signer.completedAt,declined:envelope.status==='declined'?{by:party(envelope,envelope.signers.findIndex(s=>s.declinedAt&&!s.removedAt)).name,at:envelope.signers.find(s=>s.declinedAt&&!s.removedAt)?.declinedAt,withdrawn:Boolean(envelope.signers.find(s=>s.declinedAt&&!s.removedAt)?.consentWithdrawn)}:undefined,allowPaper:Boolean(envelope.allowPaper)&&['signer','witness'].includes(signer.role??'signer'),allowReassign:Boolean(envelope.allowReassign)&&['signer','witness'].includes(signer.role??'signer')&&signer.witnessFor===undefined&&!signer.inPerson&&!signer.group,paper:signer.paper&&{status:signer.paper.status,uploadedAt:signer.paper.uploadedAt,pages:signer.paper.pages,reason:signer.paper.reason},disclosure:{...disclosure,acceptedAt:signer.disclosure?.version===disclosure.version?signer.disclosure.acceptedAt:undefined},canSign:!expired&&!signer.signedAt&&!signer.completedAt&&current.includes(recipient.signer),waitingForTurn:!expired&&envelope.status==='awaiting_signature'&&!signer.signedAt&&!current.includes(recipient.signer),routingOrder:routingOrder(envelope,recipient.signer),fields:recipientFields(scopedFields(envelope,recipient.signer,own),show),...(show&&current.includes(recipient.signer)?{progress:envelope.freeForm?saved.values:savedProgress(recipient,own)}:{}),...(verified&&access.passed&&!expired&&!['voided','declined','prepared','expired'].includes(envelope.status)&&(signer.disclosure||signer.signedAt)&&(!signer.group||signer.group.signedBy===undefined||signer.group.signedBy===recipient.member)?{supplements:supplementStatus(envelope,recipient.signer,recipient.member)}:{}),pageSizes:recipientPages(envelope,recipient.signer).map(i=>envelope.pageSizes[i]),expiresAt:envelope.expiresAt} }
/** SIGNX-001: the signer's saved entries (progress.ts), limited to the fields assigned to them now. */
function savedProgress(recipient: Recipient, fields: Envelope['fields']) { const saved=recipient.progress?JSON.parse(recipient.progress) as Record<string,string>:{};return Object.fromEntries(fields.flatMap(f=>typeof saved[f.id]==='string'?[[f.id,saved[f.id]]]:[])) }
/** MANAGE-005: the first time a verified signer who agreed to the disclosure opens the unsigned document, recorded as
 * viewed. A concurrent change to the envelope wins and the next opening records it. */
async function recordView(env: Env, context: SigningContext) {
  const before = context.envelope, signer = context.recipient.signer
  if (before.events.some(e => e.action === 'signer.viewed' && e.detail.signer === signer && e.detail.member === context.recipient.member)) return
  const after = structuredClone(before)
  await appendEvent(after, 'signer.viewed', `signer:${signer + 1}`, { signer, email: recipientOf(context).email, ...memberDetail(context) })
  try { await commitEnvelope(env, before, after, null); await dispatchMail(env, before.id) } catch (error) { if (!(error instanceof Refusal) || error.status !== 409) throw error }
}
/** ROUTE-005: after another member signed for the group, this member's link shows that and opens nothing more. */
export function notGroupSigner(context: SigningContext) { const g=context.envelope.signers[context.recipient.signer].group;insist(!g||g.signedBy===undefined||g.signedBy===context.recipient.member,`${g?.name} was signed for by ${g?.members[g?.signedBy??0]?.name}; the completed copy goes to the member who signed.`,409) }
export async function signingDocument(env: Env, context: SigningContext, index?:number) {
  insist(context.verified,'Verify your identity before opening the document.',401);notGroupSigner(context)
  insist(!context.envelope.imported&&!['voided','declined','prepared','expired'].includes(context.envelope.status),'This document is no longer open.',409);accessGate(context)
  if(context.envelope.status!=='completed'){active(context.envelope);disclosureGate(recipientOf(context),'opening the document',context.envelope.consumerDisclosure)}
  const d=index===undefined?undefined:context.envelope.documents?.[index]
  if(index!==undefined)insist(Number.isInteger(index)&&d&&canSeeDocument(context.envelope,index,context.recipient.signer),'Document not found.',404)
  const bytes=context.envelope.signers[context.recipient.signer].witnessFor!==undefined&&context.envelope.status!=='completed'?await witnessDocument(env,context.envelope,context.recipient.signer,index):d?await readBlob(env.DB,context.envelope.id,`document-${index}`,d.sha256):await recipientPdf(env,context.envelope,context.recipient.signer)
  if(context.envelope.status!=='completed') {
    if(isViewRole(context.envelope.signers[context.recipient.signer].role)) await recordRecipientOpening(env,context,index===undefined?(context.envelope.documents?visibleDocumentIndexes(context.envelope,context.recipient.signer):[0]):[index])
    else {await recordView(env,context);await recordFollowupView(env,context)}
  }
  return download(bytes,d?.filename??context.envelope.filename,'application/pdf',true)
}
export { requestCode, verifyCode } from './signing-auth'
/** IDV-001: a link-only recipient opens a signing session with the link alone (after their access code, if any): no
 * code is sent or asked. The opening is recorded with the client's network evidence as the recipient's authentication.
 * Refused when mail is off, where the owner's once-visible link would be the only factor. */
export async function openLink(env: Env, context: SigningContext) { insist(!context.envelope.signers[context.recipient.signer].inPerson,'The host must open in-person signing.',403); insist(context.envelope.signers[context.recipient.signer]?.linkOnly,'This invitation needs a verification code.',409);insist(!mailSuppressed(env),'Mail is not set up. Ask the sender for a verification code.',409);turn(context,true);accessGate(context);const r=context.recipient,after=structuredClone(context.envelope),session=secret(),expires=Date.now()+24*60*60_000;await appendEvent(after,'signer.link_opened',`signer:${r.signer+1}`,{signer:r.signer,email:recipientOf(context).email,...memberDetail(context),...context.client});await commitEnvelope(env,context.envelope,after,null,[env.DB.prepare('UPDATE iw_signers SET session_hash=?,session_expires=? WHERE envelope_id=? AND signer=?').bind(await sha256(session),expires,after.id,r.row)],[liveGuard(context,true)]);return signerCookie(env,context.token,session) }
/** The signer session cookie, scoped to one signing link. */
export const signerCookie=(env: Env, token: string, session: string)=>`${cookieName}=${session}; Path=/api/sign/${token}; HttpOnly; SameSite=Strict; Max-Age=86400${new URL(env.AUTH_ORIGIN).protocol==='https:'?'; Secure':''}`
/** After the signer at `index` has signed, electronically or on paper: complete the envelope with its executed PDF and
 * certificate once everyone has signed; otherwise, when nobody else at this routing order is still to sign, hand every
 * signer at the next order a fresh link together (ROUTE-002). */
export async function advanceAfterSigning(env: Env, after: Envelope, index: number, mark?: Uint8Array, initialsMark?: Uint8Array) {
  for (const signer of after.signers) requirePaidSignature(signer)
  const activate = after.signers[index].signedAt && after.signers[index].witnesses &&
    !after.events.some(e => e.action === 'witness.activated' && e.detail.signer === index)
  const witnessWrites = activate ? await activateWitnesses(env, after, index) : []
  await resolveRouting(after, now())
  const writes = [...witnessWrites, env.DB.prepare(`UPDATE iw_signers SET progress=NULL,link_sealed=NULL,session_hash=CASE WHEN ? THEN NULL ELSE session_hash END WHERE envelope_id=? AND ${placeRowsSql}`)
    .bind(after.signers[index].inPerson ? 1 : 0, after.id, ...placeRows(index))]

  if (after.signers.every(routeSettled)) {
    const seal = pdfSealer(env)
    const scans = await Promise.all(after.signers.flatMap((s, i) => s.paper?.status === 'accepted'
      ? [readBlob(env.DB, after.id, paperKind(i), s.paper.sha256).then(bytes => ({ bytes, mediaType: s.paper!.mediaType }))]
      : []))
    const marks = new Map(await Promise.all(after.signers.flatMap((s, i) => s.paper?.status === 'accepted' ? [] : [false, true].flatMap(initials => {
      const adoption = initials ? s.initialsAdoption : s.adoption
      if (!adoption || adoption.method === 'typed') return []
      const current = initials ? initialsMark : mark
      const kind = markKind(i, initials)
      const bytes = i === index && current ? Promise.resolve(current) : readBlob(env.DB, after.id, kind, adoption.sha256)
      return [bytes.then(value => [kind, value] as const)]
    }))))
    const rendered = await signedPdf(await readBlob(env.DB, after.id, 'original', after.originalSha256), after, scans, marks)
    const sealed = await seal?.(rendered)
    const signed = sealed?.bytes ?? rendered
    if (sealed) after.pdfSeal = { sourceBytes: rendered.length, signerCertificateSha256: sealed.signerCertificateSha256 }
    after.signedSha256 = await sha256(signed)
    after.status = 'completed'
    writes.push(...await executedDocuments(env, after, rendered, seal))
    const completedAt = now()
    await appendEvent(after, 'envelope.completed', 'inkwell', {
      signedSha256: after.signedSha256, originalSha256: after.originalSha256, documents: after.documents,
      ...(after.pdfSeal ? { pdfSeal: after.pdfSeal } : {}),
    }, completedAt)
    await verifyCompletedRevision(env,after);await resolveCopyRouting(after, now())
    const mailed = await completedCopyRecipients(env, after)
    const certificate = await certificatePdf(after, mailed)
    after.certificateSha256 = await sha256(certificate)
    await appendEvent(after, 'certificate.created', 'inkwell', { certificateSha256: after.certificateSha256 })
    writes.push(
      env.DB.prepare('UPDATE iw_signers SET link_sealed=NULL WHERE envelope_id=?').bind(after.id),
      ...await stagedBlobWrites(env, after.id, 'signed', signed),
      ...blobWrites(env.DB, after.id, 'certificate', certificate),
      ...await completedCopyWrites(env, after, signed.length + certificate.length, mailed),
      ...await filingWrites(env, after),
      ...(!handoffHold(after) ? [onboardingCompletionWrite(env, after, completedAt, after.signedSha256)] : []),
    )
    return writes
  }

  const next = currentSigners(after)
  if (next.length && routingOrder(after, next[0]) !== routingOrder(after, index)) {
    for (const i of next.filter(i => !after.signers[i].inPerson)) {
      if (after.signers[i].group) {
        writes.push(...await memberLinkWrites(env, after, i, false, !mailSuppressed(env)))
        continue
      }
      const token = secret()
      writes.push(
        env.DB.prepare('UPDATE iw_signers SET token_hash=?,link_sealed=? WHERE envelope_id=? AND signer=?')
          .bind(await sha256(token), await sealLink(env, after.id, i, token), after.id, i),
        ...(mailSuppressed(env) ? [] : [invitationWrite(env, after, i, token)]),
      )
    }
  }
  return writes
}
export const paperKind=(signer:number)=>`paper-${signer}`
export async function signEnvelope(env: Env, context: SigningContext, input:Record<string,unknown>,request:Request) { insist(context.verified,'Verify your email before signing.',401);const commandId=text(input.commandId,'a command ID',100),fingerprint=await sha256(canonical({...(context.envelope.freeForm?{fields:input.fields}:{}),values:input.values,consent:input.consent,adoption:input.adoption,initialsAdoption:input.initialsAdoption,timeZone:input.timeZone,...(input.language===undefined?{}:{language:input.language}),...(context.envelope.part11?{signingReason:input.signingReason}:{})})),key=`signer:${context.envelope.id}:${context.recipient.row}`,previous=await previousCommand(env.DB,key,commandId,fingerprint);if(previous){await dispatchMail(env,context.envelope.id);return previous}turn(context);insist(['signer','witness'].includes(context.envelope.signers[context.recipient.signer].role??'signer'),'Use the action assigned to your recipient role.',403);accessGate(context);const signing=recipientOf(context),language=readSigningLanguage(signing,input.language);disclosureGate(signing,'signing',context.envelope.consumerDisclosure,language);requireSupplements(context.envelope,context.recipient.signer,context.recipient.member);insist(context.envelope.signers[context.recipient.signer].paper?.status!=='pending','Your paper signature is waiting for the sender’s review.',409);insist(input.consent===true,'Explicit consent is required to sign electronically.');const raw=object(input.values),values:Record<string,string>={};insist(context.envelope.freeForm||input.fields===undefined,'Fields cannot be placed in this envelope.');const assigned=context.envelope.freeForm?placedFields(context.envelope,context.recipient.signer,input.fields):context.envelope.fields.filter(f=>f.signer===context.recipient.signer);if(context.envelope.freeForm&&context.envelope.documents){documentFields(assigned,context.envelope.documents,context.envelope.signers.length,true,[],context.envelope.signers);for(const [i,d] of context.envelope.documents.entries())if(d.mode==='sign'&&canSeeDocument(context.envelope,i,context.recipient.signer))insist(assigned.some(f=>f.document===i&&f.type==='signature'),`Place your signature on ${d.filename}.`)}if(context.envelope.freeForm&&context.envelope.signers[context.recipient.signer].witnessFor!==undefined){const witness=context.envelope.signers[context.recipient.signer],rule=context.envelope.signers[witness.witnessFor!].witnesses!;for(const type of ['signature','full_name','date_signed',...(rule.address?['text']:[])])insist(assigned.some(f=>f.type===type),`Place your witness ${type==='text'?'address':type.replaceAll('_',' ')} before signing.`)}insist(Object.keys(raw).every(k=>assigned.some(f=>f.id===k)),'Complete exactly the fields assigned to you.');const payment=await signingPaymentProof(env,context),proof=await signatureProof(env,context,input,request),signedAt=now(),hasDate=assigned.some(f=>f.type==='date_signed'),timeZone=hasDate?text(input.timeZone,'your US signing time zone',40):undefined;if(timeZone)insist(signingZones.includes(timeZone),'Choose a US signing time zone.');const supplied={...raw,...Object.fromEntries(assigned.filter(f=>f.type==='date_signed').map(f=>[f.id,signingDay(signedAt,timeZone!)]))};const resolved=resolveFieldValues(assigned,supplied),fields=visibleFields(assigned,resolved);assertLockedValues(fields,raw);insist(fields.some(f=>f.type==='signature'),'At least one visible signature field is required.');for(const field of fields){if(!requiredField(field,assigned,resolved)&&!resolved[field.id]){if(field.prefill&&!field.readOnly&&Object.hasOwn(raw,field.id))values[field.id]='';continue;}const value=text(resolved[field.id],field.label,field.type==='stamp'?MAX_STAMP_VALUE:500);if(field.type==='checkbox'&&requiredField(field,assigned,resolved))insist(value==='true',`Check ${field.label}.`);insist(!/[\r\n\t]/.test(value),'Signing values must fit on one line.');if(field.type==='date')insist(/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value,`Enter a valid date for ${field.label}.`);values[field.id]=value}const {adoption,image}=await parseAdoption(input.adoption, context.envelope.adoptionMethods),names=[...new Set(fields.filter(f=>f.type==='signature'&&values[f.id]).map(f=>values[f.id]))];insist(names.length===1,'Your adopted signature applies to every signature field: enter the same name in each.');const initialsFields=fields.filter(f=>f.type==='initials'&&values[f.id]),initialsNames=[...new Set(initialsFields.map(f=>values[f.id]))];insist(initialsNames.length<=1,'Your adopted initials apply to every initials field: enter the same initials in each.');const initials=initialsFields.length?await parseAdoption(input.initialsAdoption, context.envelope.adoptionMethods):undefined;const before=context.envelope,after=structuredClone(before),index=context.recipient.signer;if(after.freeForm)after.fields.push(...assigned);await validatePdfText(assigned.map(field=>field.label));await validateSigningValues(after,index,values,adoption,initials?.adoption);const member=sessionMember(before,index),saved=await savedSignature(env,member),reused=Boolean(saved&&names.length&&names[0]===saved.signature&&sameMark(adoption,saved.adoption));after.signers[index]={...after.signers[index],...(payment?{paymentReceipt:payment.receipt}:{}),values,signedAt,signingLanguage:language,adoption,...(proof?{part11:proof.evidence}:{}),...(initials?{initialsAdoption:initials.adoption}:{}),...(timeZone?{signingTimeZone:timeZone}:{}),...(after.signers[index].group?{disclosure:signing.disclosure,group:{...after.signers[index].group!,signedBy:context.recipient.member}}:{})};await appendEvent(after,'signer.signed',`signer:${index+1}`,{signer:index,email:signing.email,...(env.embedProvenance?{embedding:env.embedProvenance}:{}),...memberDetail(context),...(proof?{part11:proof.evidence}:{}),...(payment?{payment:payment.receipt}:{}),consent:true,language,statement:signatureConsent[language],disclosureVersion:after.signers[index].disclosure?.version,originalSha256:after.originalSha256,valuesSha256:await sha256(canonical(signingValuesRecord(after,index,values))),...(after.freeForm?{freeForm:true,freeFormSetting:after.freeFormSetting}:{}),stamps:await stampEvidence(fields,values),adoption:adoption.method,...(adoption.style?{style:adoption.style}:{}),...(adoption.sha256?{markSha256:adoption.sha256,mediaType:adoption.mediaType}:{}),saved:reused,...(initials?{initialsAdoption:initials.adoption,initialsSaved:Boolean(saved?.initials&&initialsNames[0]===saved.initials.value&&sameMark(initials.adoption,saved.initials.adoption))}:{}),...(timeZone?{timeZone}:{}),...(member?{operator:member}:{}),...context.client});const writes=[...(payment?[payment.write]:[]),...(proof?[proof.consume]:[]),...(image?blobWrites(env.DB,after.id,markKind(index),image):[]),...(initials?.image?blobWrites(env.DB,after.id,markKind(index,true),initials.image):[]),...await advanceAfterSigning(env,after,index,image,initials?.image)];if(member&&names.length)writes.push(saveSignatureWrite(env,member,names[0],adoption,image,initials?{value:initialsNames[0],adoption:initials.adoption,...(initials.image?{imageBase64:btoa(Array.from(initials.image,b=>String.fromCharCode(b)).join(''))}:{})}:saved?.initials));const result={id:after.id,status:after.status,signedAt};writes.push(commandWrite(env.DB,key,commandId,fingerprint,result));await commitEnvelope(env,before,after,null,writes,[liveGuard(context),sessionGuard(context),...(payment?[payment.guard]:[]),...(proof?[proof.fence,...proof.identityGuards]:[])]);if(after.status==='completed'){await readBlob(env.DB,after.id,'signed',after.signedSha256);await readBlob(env.DB,after.id,'certificate',after.certificateSha256)}await dispatchMail(env,after.id);return result }
/** SIGNX-005: before first signing, the current signer agrees to the disclosure; its version, fingerprint and the
 * agreement time go into the record. */
function readSigningLanguage(signer: Signer, requested: unknown): SigningLanguage {
  insist(requested === undefined || isSigningLanguage(requested), 'Choose English or Spanish.')
  return requested ?? recipientLanguage(signer)
}
export function disclosureGate(signer: Signer, action: string, addition?: Envelope['consumerDisclosure'], language = recipientLanguage(signer)) { insist(signer.signedAt||signer.disclosure?.version===disclosureFor(signer,addition,language).version,`Review and agree to the electronic record and signature disclosure before ${action}.`,403) }
export async function acceptDisclosure(env: Env, context: SigningContext, input: Record<string, unknown>, request: Request) {
  insist(context.verified, 'Verify your email before agreeing to the disclosure.', 401)
  turn(context)
  accessGate(context)
  const signer = recipientOf(context), language = readSigningLanguage(signer, input.language)
  const before = context.envelope, disclosure = disclosureFor(signer, before.consumerDisclosure, language)
  insist(input.version === disclosure.version, 'The disclosure changed. Review the current disclosure and agree again.', 409)
  insist(input.agree === true, 'Agree to the electronic record and signature disclosure to continue.')
  if (signer.disclosure?.version === disclosure.version) return { version: disclosure.version, acceptedAt: signer.disclosure.acceptedAt }
  const after = structuredClone(before), index = context.recipient.signer, member = context.recipient.member
  const accepted = { version: disclosure.version, language, sha256: await sha256(canonical(disclosure)), acceptedAt: now() }
  const place = after.signers[index]
  if (member !== undefined && place.group) place.group.members[member].disclosure = accepted
  else place.disclosure = accepted
  await appendEvent(after, 'signer.disclosure_accepted', `signer:${index + 1}`, { signer: index, email: signer.email, ...memberDetail(context), version: accepted.version, language, disclosureSha256: accepted.sha256, statement: (signer.role && !['signer', 'witness'].includes(signer.role) ? recipientDisclosureConsent : disclosureConsent)[language], ...context.client }, accepted.acceptedAt)
  await commitEnvelope(env, before, after, null, [], [liveGuard(context), sessionGuard(context)])
  return { version: accepted.version, acceptedAt: accepted.acceptedAt }
}
export const sessionGuard=(context: SigningContext):Guard=>({sql:'EXISTS(SELECT 1 FROM iw_signers WHERE envelope_id=? AND signer=? AND session_hash=? AND session_expires>?)',values:[context.envelope.id,context.recipient.row,context.recipient.session_hash,Date.now()]})
/** SIGNX-004: the current signer declines with a reason. SIGNX-005: a signer who agreed to the disclosure withdraws
 * consent. Either way the envelope stops, no later signer is invited, the sender and every signer who already signed are told,
 * and a certificate records it. */
export const declineEnvelope=(env: Env, context: SigningContext, input:Record<string,unknown>, request:Request)=>context.envelope.signers[context.recipient.signer].witnessFor!==undefined?declineWitness(env,context,input):stopEnvelope(env,context,input,request,false)
export async function withdrawConsent(env: Env, context: SigningContext, input:Record<string,unknown>, request:Request) { insist(recipientOf(context).disclosure,'Only a signer who agreed to the disclosure can withdraw consent. Decline to sign instead.',409);return context.envelope.signers[context.recipient.signer].witnessFor!==undefined?declineWitness(env,context,{...input,reason:input.reason||'Withdrew consent to witnessing.'}):stopEnvelope(env,context,{...input,reason:input.reason||'Withdrew consent to electronic records and signatures.'},request,true) }
async function stopEnvelope(env: Env, context: SigningContext, input:Record<string,unknown>, request:Request, withdrawn:boolean) { insist(context.verified,withdrawn?'Verify your email before withdrawing consent.':'Verify your email before declining.',401);const commandId=text(input.commandId,'a command ID',100),reason=text(input.reason,withdrawn?'a reason for withdrawing':'a reason for declining',500).replace(/\s+/g,' '),fingerprint=await sha256(canonical(withdrawn?{withdraw:reason}:{decline:reason})),key=`signer:${context.envelope.id}:${context.recipient.row}`,previous=await previousCommand(env.DB,key,commandId,fingerprint);if(previous){await dispatchMail(env,context.envelope.id);return previous}turn(context);accessGate(context);insist(reason.length>=3,'Give a reason for declining (at least 3 characters).');await validatePdfText([reason]);const before=context.envelope,after=structuredClone(before),index=context.recipient.signer,declinedAt=now(),decliner=recipientOf(context);after.signers[index]={...after.signers[index],declinedAt,declineReason:reason,...(withdrawn?{consentWithdrawn:true}:{}),...(after.signers[index].group?{group:{...after.signers[index].group!,declinedBy:context.recipient.member}}:{})};after.status='declined';await appendEvent(after,withdrawn?'signer.consent_withdrawn':'signer.declined',`signer:${index+1}`,{signer:index,email:decliner.email,...memberDetail(context),reason,...(withdrawn?{disclosureVersion:decliner.disclosure?.version}:{}),...context.client});const certificate=await certificatePdf(after);after.certificateSha256=await sha256(certificate);await appendEvent(after,'certificate.created','inkwell',{certificateSha256:after.certificateSha256});const sender=await env.DB.prepare('SELECT email,display_name FROM oa_operators WHERE id=?').bind(after.createdBy).first<{email:string;display_name:string}>();// DELIV-008 tells the sender (and edit-share holders) as each of them chose; here, every signer who already signed.
const notified=new Map<string,string>();for(const s of after.signers.flatMap((s,i)=>s.signedAt?[party(after,i)]:[]))if(s.email.toLowerCase()!==sender?.email.toLowerCase()&&!notified.has(s.email.toLowerCase()))notified.set(s.email.toLowerCase(),s.name);const notices=mailSuppressed(env)?[]:[...notified].map(([email,name])=>noticeWrite(env.DB,after,index,email,withdrawn?`Consent withdrawn: ${after.title}`:`Declined: ${after.title}`,`${name},\n\n${decliner.name} ${withdrawn?'withdrew consent to electronic records and signatures for':'declined to sign'} ${after.title}.\nReason: ${reason}\n\nThe envelope has stopped and no further recipients will be invited.`));const result={id:after.id,status:after.status,declinedAt,...(withdrawn?{consentWithdrawn:true}:{})};await commitEnvelope(env,before,after,null,[env.DB.prepare('UPDATE iw_signers SET link_sealed=NULL WHERE envelope_id=?').bind(after.id),env.DB.prepare("UPDATE iw_mail SET state='cancelled',body='' WHERE envelope_id=? AND state='pending'").bind(after.id),env.DB.prepare('UPDATE iw_signers SET code_hash=NULL,session_hash=NULL WHERE envelope_id=? AND signer<>?').bind(after.id,context.recipient.row),env.DB.prepare('UPDATE iw_signers SET progress=NULL WHERE envelope_id=?').bind(after.id),...blobWrites(env.DB,after.id,'certificate',certificate),...notices,commandWrite(env.DB,key,commandId,fingerprint,result)],[liveGuard(context),sessionGuard(context)]);await readBlob(env.DB,after.id,'certificate',after.certificateSha256);await dispatchMail(env,after.id);return result }
export async function signerArtifact(env:Env,context:SigningContext,kind:string){insist(context.verified,'Verify your email before downloading completed artifacts.',401);notGroupSigner(context);insist(context.envelope.status==='completed'&&(['signed','certificate'].includes(kind)||/^executed-[0-9]+$/.test(kind)),'Completed artifacts are not available.',404);accessGate(context);return recipientArtifact(env,context.envelope,context.recipient.signer,kind)}
