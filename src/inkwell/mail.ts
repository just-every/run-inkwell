import { dispatchSalesforceWriteback } from './salesforce-writeback'
import { dispatchHubspotWriteback } from './hubspot-writeback'
import { dispatchFiling } from './filing'
import { recipientPdf, recipientCertificate } from './document-visibility'
import { followupRecipients } from './followup-recipients'
import { mailSuppressed } from './manual-invitations'
import { invitationReady } from './mail-readiness'
import { operatorMail } from '../mail.server.mjs'
import { id, now, insist, party, type Env, type Envelope } from './model'
import { readBlob } from './blobs'
import { dispatchNotices } from './notices'
/** ROUTE-005: a group place's mail goes to one member (`member`), never to the group's list of addresses. */
export function mailWrite(db: D1Database, envelope: Envelope, signer: number, kind: 'invitation' | 'code', body: string, member?: number) { insist(!envelope.signers[signer].inPerson, 'In-person signers use a hosted session and cannot receive signing invitations or email verification codes.', 409); insist(!envelope.signers[signer].group === (member === undefined), 'Signing group mail goes to one member at a time.', 409); return db.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,state) VALUES(?,?,?,?,?,?,?,?,?)').bind(id(),envelope.id,signer,kind,party(envelope,signer,member).email,kind==='code'?'Your Inkwell verification code':envelope.subject??`${envelope.signers[signer].role==='approver'?'Please approve':envelope.signers[signer].role==='form_filler'?'Please complete fields':envelope.signers[signer].role==='specify_recipients'?'Please name recipients':envelope.signers[signer].role==='editor'?'Please edit recipients':['needs_to_view','certified_delivery'].includes(envelope.signers[signer].role??'')?'Please open documents':'Please sign'}: ${envelope.title}`,envelope.testMode?'':body,now(),envelope.testMode?'cancelled':'pending') }
/** A notice to someone who is not the signer at `signer`, such as the sender or an earlier signer. */
export function noticeWrite(db: D1Database, envelope: Envelope, signer: number, recipient: string, subject: string, body: string) { return db.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,state) VALUES(?,?,?,?,?,?,?,?,?)').bind(id(),envelope.id,signer,'notice',recipient,subject,envelope.testMode?'':body,now(),envelope.testMode?'cancelled':'pending') }
/** DELIV-007: a party's completed copy (a secure link, or the files attached at dispatch when `token` is absent), or
 * with `code`, the code that opens that link. `signer` holds the party's index (completed-copies.ts). */
export function copyWrite(env: Env, envelope: Envelope, party: number, recipient: { name: string; email: string }, token?: string, code?: string) {
  const [kind, subject, body, attach] = code ? ['copy_code', 'Your Inkwell code for a completed copy', `Your code to open the completed copy of ${envelope.title} is ${code}.\n\nIt expires in 10 minutes. Do not share it.`, 0]
    : token ? ['copy', `Completed: ${envelope.title}`, `${recipient.name},\n\nEveryone has signed ${envelope.title}. Your completed copy, the executed PDF and its certificate, is here:\n${new URL('/copy/' + token, env.AUTH_ORIGIN).href}\n\nYou will enter a code sent to this mailbox before downloading.`, 0]
    : ['copy', `Completed: ${envelope.title}`, `${recipient.name},\n\nEveryone has signed ${envelope.title}. Your completed copy, the executed PDF and its certificate, is attached.`, 1]
  return env.DB.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,attach) VALUES(?,?,?,?,?,?,?,?,?)').bind(id(), envelope.id, party, kind, recipient.email, subject, body, now(), attach)
}
/** An invitation: the envelope's message and only this recipient's private message (PREP-009), then the link. */
export function invitationWrite(env: Env, envelope: Envelope, signer: number, token: string, member?: number) { const group=envelope.signers[signer].group; return mailWrite(env.DB,envelope,signer,'invitation',`${party(envelope,signer,member).name},\n\n${[envelope.message,envelope.signers[signer].message].filter(Boolean).map(m=>m+'\n\n').join('')}Please ${envelope.signers[signer].role==='approver'?'review and approve':envelope.signers[signer].role==='form_filler'?'complete your assigned fields for':envelope.signers[signer].role==='specify_recipients'?'name the granted later recipients for':envelope.signers[signer].role==='editor'?'edit the granted later recipients for':['needs_to_view','certified_delivery'].includes(envelope.signers[signer].role??'')?'open the documents for':envelope.signers[signer].role==='witness'?`witness ${envelope.signers[envelope.signers[signer].witnessFor!].name}’s completed signature on`:'review and sign'} ${envelope.title}${group?` for the signing group ${group.name}. Any one member of the group signs for it; once one has signed, the others no longer need to`:''}.\n${new URL('/sign/'+token,env.AUTH_ORIGIN).href}\n\nThis invitation expires ${envelope.expiresAt}. You will verify ${envelope.signers[signer].sms?'a code sent to your mobile number':'your email'} and explicitly confirm your ${envelope.signers[signer].role==='approver'?'approval':envelope.signers[signer].role==='form_filler'?'completed fields':envelope.signers[signer].role && !['signer','witness'].includes(envelope.signers[signer].role!)?'assigned action':'signature'}.`,member) }
const escape = (value: string) => value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export function htmlBody(body: string, label: string) { return body.split('\n').map(line => /^https?:\/\/[^\s]+$/.test(line) ? `<p><a href="${escape(line)}">${label}</a></p>` : `<p>${escape(line) || '&nbsp;'}</p>`).join('') }
/** Durable jobs are claimed once. Uncertain provider responses never trigger blind retries. DELIV-001: each message keeps
 * the provider that took it and the id it returned, so that provider's signed delivery events find it (delivery.ts). */
/** ROUTE-004's approval notices are about a draft, so notices also go while an envelope is prepared. */
export async function dispatchMail(env: Env, envelopeId: string) {
 if(await env.DB.prepare("SELECT 1 FROM iw_envelopes WHERE id=? AND json_extract(data,'$.testMode')=1").bind(envelopeId).first()){await env.DB.prepare("UPDATE iw_mail SET state='cancelled',body='' WHERE envelope_id=? AND state='pending'").bind(envelopeId).run();return}
 await dispatchFiling(env,envelopeId)
 await dispatchHubspotWriteback(env,envelopeId)
 await dispatchSalesforceWriteback(env,envelopeId)
 await dispatchNotices(env)
 if(mailSuppressed(env)){await env.DB.prepare("UPDATE iw_mail SET state='cancelled',body='' WHERE envelope_id=? AND state='pending'").bind(envelopeId).run();return}
 await env.DB.prepare("UPDATE iw_mail SET state='cancelled',body='' WHERE envelope_id=? AND state='pending' AND kind IN ('invitation','code') AND EXISTS(SELECT 1 FROM iw_envelopes WHERE id=iw_mail.envelope_id AND json_extract(data,'$.signers[' || iw_mail.signer || '].inPerson')=1)").bind(envelopeId).run()
 const jobs=(await env.DB.prepare("SELECT id,kind FROM iw_mail WHERE envelope_id=? AND state='pending'").bind(envelopeId).all<{id:string;kind:string}>()).results
 if(!jobs.length)return
 const sender=operatorMail(env);insist(sender&&env.MAIL_FROM,'Email delivery is not configured. Ask the owner to configure mail.',503)
 let ready: boolean | undefined
 for(const job of jobs){
  // A later signing turn can queue the first invitation after the signature has been saved.
  // Leave that invitation pending if DNS blocks it so the hourly pass can release it.
  if(job.kind==='invitation'&&!(ready??=await invitationReady(env)))continue
  const claimed=await env.DB.prepare(`UPDATE iw_mail SET state='sending' WHERE id=? AND state='pending'
   AND (followup_version IS NULL OR EXISTS(SELECT 1 FROM iw_followup_grants g JOIN oa_operators o ON o.id=g.member_id
    JOIN iw_envelopes e ON e.id=g.envelope_id WHERE g.envelope_id=iw_mail.envelope_id AND g.version=iw_mail.followup_version AND g.state='active'
    AND o.status='active' AND o.version=g.member_version AND (o.role IN ('owner','admin') OR (o.role='member' AND COALESCE((SELECT role FROM iw_member_roles WHERE operator_id=o.id),'viewer')='sender' AND (json_extract(e.data,'$.createdBy')=o.id OR EXISTS(SELECT 1 FROM iw_effective_shares WHERE envelope_id=e.id AND operator_id=o.id AND access='edit'))))
    AND e.version=iw_mail.followup_envelope_version))
   AND EXISTS(SELECT 1 FROM iw_envelopes WHERE id=iw_mail.envelope_id AND (iw_mail.kind NOT IN ('invitation','code') OR COALESCE(json_extract(data,'$.signers[' || iw_mail.signer || '].inPerson'),0)<>1)
    AND ((json_extract(data,'$.status')='awaiting_signature' AND json_extract(data,'$.expiresAt')>?) OR (iw_mail.kind='code' AND json_extract(data,'$.status')='completed') OR (iw_mail.kind='notice' AND json_extract(data,'$.status') IN ('prepared','declined','completed')) OR (iw_mail.kind IN ('copy','copy_code') AND json_extract(data,'$.status')='completed')))
   RETURNING id,signer,kind,recipient,subject,body,attach,followup_version`).bind(job.id,now()).first<{id:string;signer:number;kind:string;recipient:string;subject:string;body:string;attach:number;followup_version:number|null}>()
  if(!claimed){await env.DB.prepare("UPDATE iw_mail SET state='cancelled',body='' WHERE id=? AND state='pending' AND followup_version IS NOT NULL").bind(job.id).run();continue}
  let state='uncertain',messageId:string|null=null
  try{
   const attachments=claimed.attach?await completedFiles(env,envelopeId,claimed.signer):undefined
   const {getEnvelope}=await import('./storage'),{replyTo}=await import('./followup-store')
   const envelope=await getEnvelope(env.DB,envelopeId)
   const recipient=followupRecipients(envelope).find(p=>(p.place===claimed.signer||p.row===claimed.signer)&&p.email.toLowerCase()===claimed.recipient.toLowerCase())
   const reply=recipient&&(claimed.kind==='invitation'||claimed.followup_version!==null||claimed.subject.startsWith('Reminder to sign:'))?await replyTo(env,envelope,recipient.row):undefined
   const result=await sender.send({deliveryId:claimed.id,from:env.MAIL_FROM,to:[claimed.recipient],subject:claimed.subject,text:claimed.body,html:htmlBody(claimed.body,claimed.kind==='copy'?'Open your completed copy':'Review and sign'),headers:{},...(reply?{replyTo:reply}:{}),...(attachments?{attachments}:{})})
   state=['accepted','development'].includes(result.status)?'sent':result.status;messageId=result.providerMessageId
  }catch{state='uncertain'}
  await env.DB.prepare("UPDATE iw_mail SET state=?,provider=?,provider_message_id=?,sent_at=CASE WHEN ?='sent' THEN ? END,body=CASE WHEN ?='sent' THEN '' ELSE body END WHERE id=?").bind(state,env.MAIL_PROVIDER??null,messageId,state,now(),state,claimed.id).run()
  insist(state==='sent','The signing change was saved, but email delivery could not be confirmed. Check the mail provider before sending another invitation.',503)
 }
}

/** Resume invitations that never reached the provider, using the ordinary atomic job claim. */
export async function dispatchPendingInvitations(env: Env, at: number) {
 if(mailSuppressed(env))return
 const queued = (await env.DB.prepare(`SELECT m.envelope_id FROM iw_mail m JOIN iw_envelopes e ON e.id=m.envelope_id
   WHERE m.kind='invitation' AND m.state='pending' AND json_extract(e.data,'$.status')='awaiting_signature'
   AND json_extract(e.data,'$.expiresAt')>?
   GROUP BY m.envelope_id ORDER BY min(m.created_at),m.envelope_id LIMIT 50`)
   .bind(new Date(at).toISOString()).all<{envelope_id:string}>()).results
 if(!queued.length||!await invitationReady(env))return
 const failures: unknown[] = []
 for (const { envelope_id } of queued) try { await dispatchMail(env, envelope_id) } catch (error) { failures.push(error) }
 if(failures.length)throw new AggregateError(failures, 'Pending invitation delivery failed.')
}

/** DELIV-007: the executed PDF and certificate as mail attachments. */
async function completedFiles(env: Env, envelopeId: string, party:number) {
  const row = await env.DB.prepare('SELECT data FROM iw_envelopes WHERE id=?').bind(envelopeId).first<{ data: string }>(), envelope: Envelope = JSON.parse(row!.data), base = envelope.filename.replace(/\.pdf$/i, '')
  return [...(!envelope.documents||envelope.documents.some(d=>!d.visibleTo||(party<envelope.signers.length?d.visibleTo.signers.includes(party):d.visibleTo.copies.includes(party-envelope.signers.length)))?[{ filename: `${base}-executed.pdf`, contentType: 'application/pdf', content: await recipientPdf(env,envelope,party,true) }]:[]), { filename: `${base}-certificate.pdf`, contentType: 'application/pdf', content: await recipientCertificate(env,envelope,party) }]
}
