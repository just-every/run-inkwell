import { recipientLanguage } from './disclosure'
import { verificationBrand } from '../identity'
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
import { brandedFrom, type SigningBrand } from './brands'
import { ink } from '../base/theme-frame'
import type { SigningLanguage } from './signing-language'
const invitationActions = {
  signer: ['Please sign', 'Firme', 'review and sign', 'revise y firme'],
  approver: ['Please approve', 'Apruebe', 'review and approve', 'revise y apruebe'],
  form_filler: ['Please complete fields', 'Complete los campos', 'complete your assigned fields for', 'complete los campos asignados de'],
  specify_recipients: ['Please name recipients', 'Indique los destinatarios', 'name the granted later recipients for', 'indique los destinatarios posteriores autorizados para'],
  editor: ['Please edit recipients', 'Edite los destinatarios', 'edit the granted later recipients for', 'edite los destinatarios posteriores autorizados para'],
  needs_to_view: ['Please open documents', 'Abra los documentos', 'open the documents for', 'abra los documentos de'],
  certified_delivery: ['Please open documents', 'Abra los documentos', 'open the documents for', 'abra los documentos de'],
  witness: ['Please sign', 'Atestigüe la firma', 'witness', 'atestigüe la firma de'],
} as const

/** ROUTE-005: a group place's mail goes to one member (`member`), never to the group's list of addresses. */
export function mailWrite(db: D1Database, envelope: Envelope, signer: number, kind: 'invitation' | 'code', body: string, member?: number, language = envelope.signers[signer].language ?? 'en') {
  const place = envelope.signers[signer], spanish = language === 'es'
  insist(!place.inPerson, 'In-person signers use a hosted session and cannot receive signing invitations or email verification codes.', 409)
  insist(!place.group === (member === undefined), 'Signing group mail goes to one member at a time.', 409)
  const subject = kind === 'code' ? (spanish ? `Su código de verificación de ${verificationBrand}` : `Your ${verificationBrand} verification code`)
    : envelope.subject ?? `${invitationActions[place.role ?? 'signer'][spanish ? 1 : 0]}: ${envelope.title}`
  return db.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,state) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(id(), envelope.id, signer, kind, party(envelope, signer, member).email, subject, envelope.testMode ? '' : body, now(), envelope.testMode ? 'cancelled' : 'pending')
}

/** A notice to someone who is not the signer at `signer`, such as the sender or an earlier signer. */
export function noticeWrite(db: D1Database, envelope: Envelope, signer: number, recipient: string, subject: string, body: string) { return db.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,state) VALUES(?,?,?,?,?,?,?,?,?)').bind(id(),envelope.id,signer,'notice',recipient,subject,envelope.testMode?'':body,now(),envelope.testMode?'cancelled':'pending') }
/** DELIV-007: a party's completed copy (a secure link, or the files attached at dispatch when `token` is absent), or
 * with `code`, the code that opens that link. `signer` holds the party's index (completed-copies.ts). */
export function copyWrite(env: Env, envelope: Envelope, party: number, recipient: { name: string; email: string; language?: SigningLanguage }, token?: string, code?: string) {
  const spanish = recipient.language === 'es', url = token && new URL('/copy/' + token, env.AUTH_ORIGIN).href
  const subject = code ? (spanish ? `Su código de ${verificationBrand} para una copia final` : `Your ${verificationBrand} code for a completed copy`)
    : `${spanish ? 'Completado' : 'Completed'}: ${envelope.title}`
  const body = code ? (spanish
    ? `Su código para abrir la copia final de ${envelope.title} es ${code}.\n\nCaduca en 10 minutos. No lo comparta.`
    : `Your code to open the completed copy of ${envelope.title} is ${code}.\n\nIt expires in 10 minutes. Do not share it.`)
    : spanish
      ? `${recipient.name},\n\nTodas las personas han firmado ${envelope.title}. ${url ? `Aquí está su copia final, con el PDF firmado y su certificado:\n${url}\n\nAntes de descargarla, introduzca el código que recibirá en este correo.` : 'Adjuntamos su copia final, con el PDF firmado y su certificado.'}`
      : `${recipient.name},\n\nEveryone has signed ${envelope.title}. Your completed copy, the executed PDF and its certificate, is ${url ? `here:\n${url}\n\nYou will enter a code sent to this mailbox before downloading.` : 'attached.'}`
  return env.DB.prepare('INSERT INTO iw_mail(id,envelope_id,signer,kind,recipient,subject,body,created_at,attach) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(id(), envelope.id, party, code ? 'copy_code' : 'copy', recipient.email, subject, body, now(), code || token ? 0 : 1)
}

/** An invitation: the envelope's message and only this recipient's private message (PREP-009), then the link. */
export function invitationWrite(env: Env, envelope: Envelope, signer: number, token: string, member?: number) {
  const place = envelope.signers[signer], role = place.role ?? 'signer', spanish = place.language === 'es'
  const action = role === 'witness'
    ? (spanish ? `atestigüe la firma de ${envelope.signers[place.witnessFor!].name} en` : `witness ${envelope.signers[place.witnessFor!].name}’s completed signature on`)
    : invitationActions[role][spanish ? 3 : 2]
  const group = place.group && (spanish
    ? ` para el grupo de firma ${place.group.name}. Basta con la firma de un miembro del grupo`
    : ` for the signing group ${place.group.name}. Any one member of the group signs for it; once one has signed, the others no longer need to`)
  const authentication = place.sms ? (spanish ? 'un código enviado a su teléfono móvil' : 'a code sent to your mobile number') : (spanish ? 'su correo electrónico' : 'your email')
  const confirmation = role === 'approver' ? (spanish ? 'su aprobación' : 'your approval')
    : role === 'form_filler' ? (spanish ? 'los campos completados' : 'your completed fields')
    : role === 'signer' || role === 'witness' ? (spanish ? 'su firma' : 'your signature') : (spanish ? 'la acción que se le asignó' : 'your assigned action')
  const spanishAuthentication = place.linkOnly ? 'Abra el enlace'
    : place.providerAuth ? 'Complete la verificación de identidad'
    : `Verifique ${authentication}`
  const instructions = spanish
    ? `Esta invitación vence el ${envelope.expiresAt}. ${spanishAuthentication} y confirme explícitamente ${confirmation}.`
    : `This invitation expires ${envelope.expiresAt}. You will verify ${authentication} and explicitly confirm ${confirmation}.`
  const name = party(envelope, signer, member).name, message = [envelope.message, place.message].filter(Boolean).map(m => m + '\n\n').join('')
  return mailWrite(env.DB, envelope, signer, 'invitation',
    `${name},\n\n${message}${spanish ? 'Por favor,' : 'Please'} ${action} ${envelope.title}${group ?? ''}.\n${new URL('/sign/' + token, env.AUTH_ORIGIN).href}\n\n${instructions}`, member)
}
const escape = (value: string) => value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export function htmlBody(body: string, label: string, brand?: SigningBrand) {
  const linkStyle = brand ? ` style="display:inline-block;padding:12px 20px;background-color:${escape(brand.primaryColor)};color:${ink(brand.primaryColor)};border-radius:8px;"` : ''
  const content = body.split('\n').map(line => /^https?:\/\/[^\s]+$/.test(line)
    ? `<p><a href="${escape(line)}"${linkStyle}>${label}</a></p>`
    : `<p>${escape(line) || '&nbsp;'}</p>`).join('')
  if (!brand) return content
  const footer = escape(brand.footer).replace(/\r\n?|\n/g, '<br>')
  const secondary = escape(brand.secondaryColor)
  return `<div style="border-top:6px solid ${secondary};padding:16px;font-family:Arial,sans-serif;">
    <p><img src="${escape(brand.logoUrl)}" alt="" width="48" height="48" style="object-fit:contain;vertical-align:middle;"> <strong>${escape(brand.name)}</strong></p>
    ${content}<p style="border-top:1px solid ${secondary};padding-top:12px;">${footer}</p>
  </div>`
}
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
   const brand=claimed.kind==='invitation'?envelope.brand:undefined
   const recipient=followupRecipients(envelope).find(p=>(p.place===claimed.signer||p.row===claimed.signer)&&p.email.toLowerCase()===claimed.recipient.toLowerCase())
   const trackedReply=recipient&&(claimed.kind==='invitation'||claimed.followup_version!==null||claimed.subject.startsWith('Reminder to sign:'))?await replyTo(env,envelope,recipient.row):undefined
   const place = envelope.signers[claimed.signer]
   const language = claimed.kind === 'copy'
     ? (place ? recipientLanguage(place) : envelope.copies?.[claimed.signer - envelope.signers.length]?.language)
     : place?.language
   const label = claimed.kind === 'copy'
     ? (language === 'es' ? 'Abra su copia final' : 'Open your completed copy')
     : (language === 'es' ? 'Revise la solicitud' : 'Review and sign')
   const reply=trackedReply??brand?.replyTo
   const text=brand?`${brand.name}\n\n${claimed.body}\n\n${brand.footer}`:claimed.body
   const result=await sender.send({deliveryId:claimed.id,from:brand?brandedFrom(env.MAIL_FROM,brand):env.MAIL_FROM,to:[claimed.recipient],subject:claimed.subject,text,html:htmlBody(claimed.body,label,brand),headers:{},...(reply?{replyTo:reply}:{}),...(attachments?{attachments}:{})})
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
