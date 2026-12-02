import { localized, type SigningLanguage } from './signing-language'
import { displayFieldValue } from './business-fields'
import { supplementStatus } from './supplements'
import { stampEvidence, type StampEvidence } from './stamp-evidence.mjs'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { identityEvents, party, routingOrder, type SignerGroup, type AuditEvent, type Envelope, type RoutingResult, type RoutingRule } from './model'
import { encodable } from './pdf'
import { localStamp } from './zone'
import { adoptionOf, describeAdoption } from './marks'

/** RECORD-002: the certificate of completion (or of a decline or withdrawal). For every recipient it lists their routing
 * order, each authentication with its method, result, IP address and user agent, any access code, the disclosure they
 * accepted, the signature they adopted and how, and their signing or decline with its IP address and user agent; for
 * the envelope, every document's fingerprint and the full hash-chained audit trail. Every timestamp is shown in UTC
 * and in the account's US time zone. An IP address shows as "not recorded" when the request carried none.
 * ROUTE-003: each copy recipient with an include rule, its outcome at completion and whether a copy was queued; `mailed`
 * lists the party indexes that got a completed-copy email. */
export async function certificatePdf(envelope: Envelope, mailed: number[] = [], visible?:number[]) {
  if(visible)envelope={...envelope,fields:envelope.fields.filter(f=>visible.includes(f.document??0))}
  const disclosures = [...new Map(envelope.signers.flatMap(s => s.disclosure ? [[s.disclosure.version, s.disclosure.sha256]] : [])).entries()]
  const stamps = await Promise.all(envelope.signers.map((s, i) => s.signedAt ? stampEvidence(envelope.fields.filter(f => f.signer === i), s.values ?? {}) : []))
  // Both sections belong to the same stored, fingerprinted artifact.
  const languages: SigningLanguage[] = ['en']
  if (envelope.signers.some(s => s.signingLanguage === 'es' || s.disclosure?.language === 'es') || envelope.copies?.some(c => c.language === 'es')) languages.push('es')
  const document = await PDFDocument.create(), font = await document.embedFont(StandardFonts.Helvetica)
  for (const language of languages) {
    const lines = certificateLines(envelope, mailed, visible, stamps, disclosures, language)
    let page = document.addPage([595, 842]), y = 790
    for (const line of lines) {
      encodable(font, line)
      for (const part of wrap(line)) {
        if (y < 50) { page = document.addPage([595, 842]); y = 790 }
        page.drawText(part, { x: 40, y, size: 9, font, color: rgb(.08, .12, .2) })
        y -= 15
      }
    }
  }
  return document.save()
}

type Translation = ReturnType<typeof localized>
function certificateLines(envelope: Envelope, mailed: number[], visible: number[] | undefined, stamps: StampEvidence[][], disclosures: [string, string][], language: SigningLanguage) {
  const t = localized(language)
  const ruleVisible = (rule: RoutingRule | undefined) => !visible || Boolean(rule && envelope.fields.some(f => f.id === rule.field))
  const declined = envelope.signers.find(s => s.declinedAt && !s.removedAt), withdrawn = declined?.consentWithdrawn
  return [
    withdrawn ? t('Inkwell consent withdrawal certificate', 'Certificado de retirada de consentimiento de Inkwell') : declined ? t('Inkwell decline certificate', 'Certificado de rechazo de Inkwell') : t('Inkwell completion certificate', 'Certificado de finalización de Inkwell'),
    envelope.title, t(`Envelope: ${envelope.id}`, `Sobre: ${envelope.id}`), ...(envelope.copiedFrom ? [t(`Copied from envelope: ${envelope.copiedFrom}`, `Copiado del sobre: ${envelope.copiedFrom}`)] : []),
    t(`Original SHA-256: ${envelope.originalSha256}`, `SHA-256 original: ${envelope.originalSha256}`),
    ...(envelope.templates ?? (envelope.template ? [envelope.template] : [])).map(template => t(`Template: ${template.title}; version ${template.version ?? 1}; ID ${template.id}`, `Plantilla: ${template.title}; versión ${template.version ?? 1}; ID ${template.id}`)),
    ...(envelope.freeForm ? [t(`Free-form signing; setting version ${envelope.freeFormSetting?.version}; set by ${envelope.freeFormSetting?.actor} at ${stamp(envelope.freeFormSetting!.at)}`, `Firma de formato libre; versión ${envelope.freeFormSetting?.version}; configurada por ${envelope.freeFormSetting?.actor} el ${stamp(envelope.freeFormSetting!.at)}`)] : []),
    ...(envelope.documents??[]).flatMap((d,i)=>visible&&!visible.includes(i)?[]:[t(`Document ${i+1}: ${d.filename}; ${d.mode}; ${d.pages} page(s)`, `Documento ${i+1}: ${d.filename}; ${spanishDocumentMode(d.mode)}; ${d.pages} páginas`), t(`Original document SHA-256: ${d.sha256}`, `SHA-256 del documento original: ${d.sha256}`), ...(d.signedSha256?[t(`Executed document SHA-256: ${d.signedSha256}`, `SHA-256 del documento firmado: ${d.signedSha256}`)]:[])]),
    ...(envelope.supplements ?? []).map(s => t(
      `Supplemental document: ${s.label}; ${s.pages} page(s); SHA-256 ${s.sha256}; ${s.requirement === 'acknowledge' ? 'acknowledgment required' : 'view required'}; not signed`,
      `Documento complementario: ${s.label}; ${s.pages} páginas; SHA-256 ${s.sha256}; ${s.requirement === 'acknowledge' ? 'confirmación de recepción obligatoria' : 'apertura obligatoria'}; sin firma`)),
    ...(envelope.consumerDisclosure ? [t(`Additional consumer disclosure (account version ${envelope.consumerDisclosure.version}; set by ${envelope.consumerDisclosure.actor} at ${envelope.consumerDisclosure.at}):`, `Aviso adicional para consumidores (versión ${envelope.consumerDisclosure.version} de la cuenta; configurado por ${envelope.consumerDisclosure.actor} el ${envelope.consumerDisclosure.at}):`), ...envelope.consumerDisclosure.text.split('\n')] : []),
    ...disclosures.map(([version, hash]) => t(`Electronic record and signature disclosure: version ${version} (SHA-256 ${hash})`, `Aviso sobre registros y firmas electrónicas: versión ${version} (SHA-256 ${hash})`)),
    ...(declined ? [
      `${withdrawn ? t('Consent withdrawn', 'Consentimiento retirado') : t('Declined', 'Rechazado')}: ${stamp(declined.declinedAt!)} ${t('by', 'por')} ${party(envelope, envelope.signers.indexOf(declined)).name} <${party(envelope, envelope.signers.indexOf(declined)).email}>${declined.group ? t(` for the signing group ${declined.group.name}`, ` para el grupo de firma ${declined.group.name}`) : ''}`,
      `${withdrawn ? t('Withdrawal reason:', 'Motivo de la retirada:') : t('Decline reason:', 'Motivo del rechazo:')} ${declined.declineReason}`,
      t(`No executed PDF exists: the envelope stopped at the ${withdrawn ? t('withdrawal', 'retirada del consentimiento') : t('decline', 'rechazo')} and no later signer was invited.`, `No existe un PDF firmado: el sobre se detuvo por ${withdrawn ? 'retirada del consentimiento' : 'rechazo'} y no se invitó a ningún firmante posterior.`),
    ] : [t(`Signed SHA-256: ${envelope.signedSha256}`, `SHA-256 firmado: ${envelope.signedSha256}`), t(`Completed: ${stamp(envelope.signers.flatMap(s => s.signedAt || s.completedAt ? [s.signedAt ?? s.completedAt!] : []).sort().at(-1)!)}`, `Completado: ${stamp(envelope.signers.flatMap(s => s.signedAt || s.completedAt ? [s.signedAt ?? s.completedAt!] : []).sort().at(-1)!)}`)]),
    t('Evidence: each signer\'s authentication below, routing order and explicit signing consent.', 'Pruebas: autenticación de cada firmante, orden de firma y consentimiento explícito para firmar.'),
    ...(envelope.pdfSeal ? [t('The stored combined executed PDF carries a PAdES digital seal.', 'El PDF firmado combinado que se conserva lleva un sello digital PAdES.')] : []),
    ...(envelope.pdfSeal?.signerCertificateSha256 ? [t(`Combined PDF sealing certificate SHA-256: ${envelope.pdfSeal.signerCertificateSha256}`, `Certificado de sellado del PDF combinado SHA-256: ${envelope.pdfSeal.signerCertificateSha256}`)] : []),
    t('This certificate records the application audit trail.', 'Este certificado registra el historial de auditoría de la aplicación.'), '',
    ...envelope.signers.flatMap((s, i) => [
      ...(s.group ? groupLines(s.group, t).map((line, k) => k ? line : t(`Signer ${i + 1}: ${line}`, `Firmante ${i + 1}: ${line}`)) : [`${s.role==='approver'?t('Approver', 'Aprobador'):s.role==='form_filler'?t('Form filler', 'Responsable de completar el formulario'):s.role==='witness'?t('Witness', 'Testigo'):s.role==='specify_recipients'?t('Naming agent', 'Responsable de designar destinatarios'):s.role==='editor'?t('Editor', 'Editor'):s.role==='needs_to_view'?t('Needs to view', 'Responsable de abrir el documento'):s.role==='certified_delivery'?t('Certified delivery', 'Entrega certificada'):t('Signer', 'Firmante')} ${i + 1}: ${s.name} <${s.email}>`]), ...(s.witnessFor===undefined?[]:[t(`Witness for signer ${s.witnessFor+1}: ${party(envelope,s.witnessFor).name} <${party(envelope,s.witnessFor).email}>`, `Testigo del firmante ${s.witnessFor+1}: ${party(envelope,s.witnessFor).name} <${party(envelope,s.witnessFor).email}>`)]), t(`Routing order: ${routingOrder(envelope, i)}`, `Orden de firma: ${routingOrder(envelope, i)}`), ...(s.viewedDocuments?.map(v=>t(`Authenticated PDF opening: document ${v.document+1}, ${stamp(v.at)}; SHA-256 ${v.sha256}`, `Apertura autenticada del PDF: documento ${v.document+1}, ${stamp(v.at)}; SHA-256 ${v.sha256}`))??[]), ...(s.role==='certified_delivery'&&s.completedAt?[t('Delivery evidence records an authenticated PDF request; human reading is not asserted.', 'La prueba de entrega registra una solicitud autenticada del PDF, sin certificar que se haya leído.')]:[]),
      ...(envelope.documents?[`${t('Visible documents:', 'Documentos visibles:')} ${envelope.documents.flatMap((d,k)=>(!visible||visible.includes(k))&&(s.witnessFor===undefined?(!d.visibleTo||d.visibleTo.signers.includes(i)):s.witnessDocuments?.includes(k))?[d.filename]:[]).join('; ')||t('none', 'ninguno')}`]:[]),
      ...envelope.events.filter(e => e.action === 'signer.reassigned' && e.detail.signer === i).map(e => { const from = e.detail.before as { name: string; email: string }, to = e.detail.after as { name: string; email: string }; return t(`Reassigned at ${stamp(e.at)}: by ${from.name} <${from.email}> to ${to.name} <${to.email}> · Reason: ${e.detail.reason}${client(e, t)}`, `Reasignado el ${stamp(e.at)}: de ${from.name} <${from.email}> a ${to.name} <${to.email}> · Motivo: ${e.detail.reason}${client(e, t)}`) }),
      ...inPersonLines(envelope, i, t), ...authLines(envelope, i, t), ...(s.accessCode ? [accessLine(envelope, i, t)] : []),
      ...(s.signedAt && s.paper?.status !== 'accepted' ? [
        t(`Signing language: ${s.signingLanguage === 'es' ? 'Spanish' : 'English'}`, `Idioma de firma: ${s.signingLanguage === 'es' ? 'Español' : 'Inglés'}`),
      ] : []),
      ...(s.disclosure ? [t(`Disclosure ${s.disclosure.version} accepted at: ${stamp(s.disclosure.acceptedAt)}`, `Aviso ${s.disclosure.version} aceptado el: ${stamp(s.disclosure.acceptedAt)}`)] : []),
      ...supplementStatus(envelope, i, s.group?.signedBy ?? s.group?.declinedBy).flatMap(doc => [ ...(doc.viewedAt ? [t(`Supplement opened: ${doc.label} at ${stamp(doc.viewedAt)}`, `Complemento abierto: ${doc.label} el ${stamp(doc.viewedAt)}`)] : []), ...(doc.acknowledgedAt ? [t(`Supplement acknowledged: ${doc.label} at ${stamp(doc.acknowledgedAt)}; SHA-256 ${doc.sha256}`, `Recepción del complemento confirmada: ${doc.label} el ${stamp(doc.acknowledgedAt)}; SHA-256 ${doc.sha256}`)] : []) ]),
      ...(s.part11?[t(`Signing reason: ${s.part11.reason}`, `Motivo de la firma: ${s.part11.reason}`),`${s.part11.identity?t('Verified printed name:', 'Nombre completo verificado:'):t('Recorded printed name:', 'Nombre completo registrado:')} ${s.part11.name}`,...(s.part11.identity?[t(`Identity component: ${s.part11.identity.component}`, `Componente de identidad: ${s.part11.identity.component}`),t(`Identity verified at ${s.part11.identity.verifiedAt} by ${s.part11.identity.verifiedBy}: ${s.part11.identity.method}`, `Identidad verificada el ${s.part11.identity.verifiedAt} por ${s.part11.identity.verifiedBy}: ${s.part11.identity.method}`)]:[]),t(`Signature re-authenticated at ${stamp(s.part11.reauthenticatedAt)}: ${s.part11.method}`, `Nueva autenticación de la firma el ${stamp(s.part11.reauthenticatedAt)}: ${s.part11.method}`)]:[]),
      ...(s.paymentReceipt?[t(`Stripe requirement: ${s.payment?.kind}; outcome: ${s.paymentReceipt.outcome}`, `Requisito de Stripe: ${s.payment?.kind}; resultado: ${s.paymentReceipt.outcome}`),t(`Stripe reference: ${s.paymentReceipt.paymentIntent??s.paymentReceipt.setupIntent??s.paymentReceipt.reference}`, `Referencia de Stripe: ${s.paymentReceipt.paymentIntent??s.paymentReceipt.setupIntent??s.paymentReceipt.reference}`)]:[]),
      ...adoptionLines(envelope, i, t), ...placedLines(envelope, i, t), ...stamps[i].map(evidence => stampLine(evidence, t)),
      ...(s.paper?.status === 'accepted' ? [t(`Scan SHA-256: ${s.paper.sha256}`, `SHA-256 del escaneo: ${s.paper.sha256}`), t(`Scan: ${s.paper.pages} page(s) appended to the executed PDF; accepted at ${stamp(s.paper.reviewedAt!)}`, `Escaneo: ${s.paper.pages} páginas adjuntas al PDF firmado; aceptado el ${stamp(s.paper.reviewedAt!)}`)] : []),
      s.routeResult?.state === 'skipped' ? !ruleVisible(s.includeWhen)?t(`Skipped at ${stamp(s.routeResult.at)}: rule source is on a hidden document`, `Omitido el ${stamp(s.routeResult.at)}: la regla usa un documento oculto`):t(`Skipped at ${stamp(s.routeResult.at)}: ${s.includeWhen?.field} ${s.includeWhen?.operator} ${s.includeWhen?.value}; result false (source ${s.routeResult.value})`, `Omitido el ${stamp(s.routeResult.at)}: ${s.includeWhen?.field} ${s.includeWhen?.operator} ${s.includeWhen?.value}; resultado falso (origen ${s.routeResult.value})`) : s.removedAt ? s.witnessFor===undefined?t(`Not signed: removed by a correction at ${stamp(s.removedAt)}`, `Sin firma: eliminado mediante una corrección el ${stamp(s.removedAt)}`):t(`Witness declined at ${stamp(s.declinedAt!)}; returned to signer ${s.witnessFor+1}; reason: ${s.declineReason}`, `El testigo rechazó la solicitud el ${stamp(s.declinedAt!)}; devuelta al firmante ${s.witnessFor+1}; motivo: ${s.declineReason}`)
        : s.completedAt ? `${s.role==='approver'?t('Approved without signing', 'Aprobado sin firmar'):s.role==='form_filler'?t('Fields completed without signing', 'Campos completados sin firmar'):s.role==='specify_recipients'?t('Later recipients named', 'Destinatarios posteriores designados'):s.role==='editor'?t('Later recipient edits completed', 'Edición de destinatarios posteriores completada'):s.role==='certified_delivery'?t('Certified delivery PDF opened', 'PDF de entrega certificada abierto'):t('Required PDF opened', 'PDF obligatorio abierto')} ${t('at:', 'el:')} ${stamp(s.completedAt)}${network(envelope,i,['recipient.approved','recipient.filled','recipient.specified','recipient.edited','recipient.viewed','recipient.certified_delivered'], t)}` : s.signedAt ? `${t('Signed at:', 'Firmado el:')} ${stamp(s.signedAt)}${network(envelope, i, ['signer.signed', 'signer.paper_uploaded'], t)}`
        : s.declinedAt ? `${s.consentWithdrawn ? t('Consent withdrawn', 'Consentimiento retirado') : t('Declined', 'Rechazado')} ${t('at:', 'el:')} ${stamp(s.declinedAt)} · ${t('Reason:', 'Motivo:')} ${s.declineReason}${network(envelope, i, ['signer.declined', 'signer.consent_withdrawn'], t)}`
        : routingOrder(envelope, i) === routingOrder(envelope, envelope.signers.indexOf(declined!)) ? t(`Not signed: invited, but the envelope stopped at the ${withdrawn ? t('withdrawal', 'retirada del consentimiento') : t('decline', 'rechazo')}`, `Sin firma: se envió la invitación y el sobre se detuvo por ${withdrawn ? 'retirada del consentimiento' : 'rechazo'}`)
        : t(`Not signed: never invited after the ${withdrawn ? t('withdrawal', 'retirada del consentimiento') : t('decline', 'rechazo')}`, `Sin firma: no se envió la invitación tras ${withdrawn ? 'la retirada del consentimiento' : 'el rechazo'}`),
      '',
    ]),
    ...(envelope.copies??[]).flatMap((c,k)=>envelope.documents?[t(`Copy recipient ${k+1}: ${c.name} <${c.email}>`, `Destinatario de copia ${k+1}: ${c.name} <${c.email}>`),`${t('Visible documents:', 'Documentos visibles:')} ${envelope.documents.flatMap((d,i)=>(!visible||visible.includes(i))&&(!d.visibleTo||d.visibleTo.copies.includes(k))?[d.filename]:[]).join('; ')||t('none', 'ninguno')}`]:[]),
    ...(envelope.copies ?? []).flatMap((c, k) => c.includeWhen && c.routeResult ? [t(`Copy recipient ${k + 1}: ${c.name} <${c.email}>`, `Destinatario de copia ${k + 1}: ${c.name} <${c.email}>`), ruleVisible(c.includeWhen)?copyRouteLine(c.includeWhen, c.routeResult, mailed.includes(envelope.signers.length + k), t):t(`Copy routing: ${c.routeResult.state}; rule source is on a hidden document`, `Ruta de la copia: ${c.routeResult.state}; la regla usa un documento oculto`), ''] : []),
    ...envelope.events.flatMap(e => [`${stamp(e.at)} ${e.action}`, t(`Actor: ${e.actor}`, `Autor: ${e.actor}`), t(`Event hash: ${e.hash}`, `Huella del evento: ${e.hash}`)]),
  ]
}

const spanishDocumentMode = (mode: 'sign' | 'optional' | 'view') =>
  ({ sign: 'firma obligatoria', optional: 'firma opcional', view: 'solo lectura' })[mode]

/** Lines of at most `width` characters, broken between words; only a word longer than a line is cut. */
function wrap(line: string, width = 90) {
  const out: string[] = []
  let current = ''
  for (const word of line.split(' ')) {
    if (current && current.length + 1 + word.length <= width) { current += ' ' + word; continue }
    if (current) out.push(current)
    current = word
    while (current.length > width) { out.push(current.slice(0, width)); current = current.slice(width) }
  }
  out.push(current)
  return out
}
function copyRouteLine(rule: RoutingRule, result: RoutingResult, queued: boolean, t: Translation) {
  const text = `${rule.field} ${rule.operator} ${rule.value}`
  if (result.state === 'skipped') return t(`Copy skipped at ${stamp(result.at)}: ${text}; result false (source ${result.value}); no completed-copy mail or link`, `Copia omitida el ${stamp(result.at)}: ${text}; resultado falso (origen ${result.value}); sin correo ni enlace de copia final`)
  if (result.state === 'included') return t(`Copy included at ${stamp(result.at)}: ${text}; result true (source ${result.value})${queued ? '' : '; no completed-copy email was queued'}`, `Copia incluida el ${stamp(result.at)}: ${text}; resultado verdadero (origen ${result.value})${queued ? '' : '; no se puso en cola el correo de copia final'}`)
  return t(`Copy rule unresolved at ${stamp(result.at)}: ${text}; source missing or hidden; ${queued ? 'rule unresolved, copy sent' : 'no completed-copy email was queued'}`, `Regla de copia sin resolver el ${stamp(result.at)}: ${text}; origen ausente u oculto; ${queued ? 'regla sin resolver, copia enviada' : 'no se puso en cola el correo de copia final'}`)
}
const stamp = (at: string) => `${at} UTC (${localStamp(at)})`
/** ROUTE-005: a group's evidence is the acting member's (who signed or declined); until one acts, every member's. */
const forSigner = (envelope: Envelope, signer: number, actions: string[]) => { const g = envelope.signers[signer].group, m = g?.signedBy ?? g?.declinedBy; return identityEvents(envelope, signer).filter(e => actions.includes(e.action) && e.detail.signer === signer && (m === undefined || e.detail.member === m)) }
/** ROUTE-005: the group, the member who signed or declined for it, and every member invited. */
function groupLines(g: SignerGroup, t: Translation) { const acted = g.signedBy ?? g.declinedBy, by = acted === undefined ? undefined : g.members[acted]; return [t(`Signing group ${g.name}`, `Grupo de firma ${g.name}`), ...(by ? [t(`${g.signedBy !== undefined ? 'Signed' : t('Declined', 'Rechazado')} for ${g.name} by ${by.name} <${by.email}> (member ${acted! + 1} of ${g.members.length})`, `${g.signedBy !== undefined ? 'Firma' : 'Rechazo'} en nombre de ${g.name} por ${by.name} <${by.email}> (miembro ${acted! + 1} de ${g.members.length})`)] : []), `${t('Group members invited:', 'Miembros del grupo invitados:')} ${g.members.map(m => `${m.name} <${m.email}>`).join('; ')}`] }
const client = (event: AuditEvent | undefined, t: Translation) =>
  ` · IP ${event?.detail.ip || t('not recorded', 'sin registro')} · ${t('User agent:', 'Agente de usuario:')} ${event?.detail.userAgent || t('not recorded', 'sin registro')}`
const network = (envelope: Envelope, signer: number, actions: string[], t: Translation) => client(forSigner(envelope, signer, actions).at(-1), t)
/** Each signing session's authentication: an emailed code, a sender-provided code, the link alone (IDV-001) or the
 * member's own Inkwell session (MANAGE-003), with how many incorrect codes came before it. */
function authLines(envelope: Envelope, signer: number, t: Translation) {
  const rejected = forSigner(envelope, signer, ['signer.code_rejected']).length
  const provider = forSigner(envelope, signer, ['signer.provider_verified']).map(e => {
    const method = e.detail.method === 'identity' ? t('Stripe Identity government ID and selfie, name matched', 'Documento oficial y autorretrato de Stripe Identity, nombre coincidente')
      : e.detail.method === 'knowledge' ? t('Authenticate knowledge questions', 'Preguntas de validación de Authenticate')
      : t('Twilio voice-call code', 'Código por llamada de Twilio')
    return `${t('Authenticated at', 'Autenticado el')} ${stamp(e.at)}: ${method}, ${t('verified; reference', 'verificado; referencia')} ${e.detail.reference}${client(e, t)}`
  })
  const standard = forSigner(envelope, signer, ['signer.sms_verified', 'signer.email_verified', 'signer.code_verified', 'signer.session_verified', 'signer.link_opened']).map(e => {
    const at = `${t('Authenticated at', 'Autenticado el')} ${stamp(e.at)}`
    if (e.action === 'signer.link_opened') return `${at}: ${t('link only, no code (IDV-001: anyone holding the signing link), opened', 'solo enlace, sin código (IDV-001: cualquier persona con el enlace de firma), abierto')}`
    const method = e.action === 'signer.session_verified'
      ? `${t('signed-in Inkwell session of member', 'sesión de Inkwell del miembro')} ${e.detail.operator}${e.detail.signIn ? ` (${t('signed in by', 'iniciada por')} ${e.detail.signIn})` : ''}`
      : e.action === 'signer.sms_verified' ? `${t('SMS one-time code to', 'Código SMS de un solo uso al')} ${e.detail.maskedPhone}`
      : e.action === 'signer.code_verified' ? t('sender-provided verification code', 'código de verificación de la persona remitente')
      : t('emailed verification code', 'código de verificación por correo')
    const attempts = rejected && e.action !== 'signer.session_verified'
      ? t(` (${rejected} incorrect code${rejected === 1 ? '' : 's'} on record)`, ` (${rejected} ${rejected === 1 ? 'código incorrecto registrado' : 'códigos incorrectos registrados'})`)
      : ''
    return `${at}: ${method}, ${t('verified', 'verificado')}${attempts}${client(e, t)}`
  })
  const inApp = forSigner(envelope, signer, ['signer.provider_opened']).filter(e => e.detail.signIn)
    .map(e => t(
      `Opened in Inkwell by member ${e.detail.operator}, signed in by ${e.detail.signIn} at ${stamp(e.at)}${client(e, t)}`,
      `Abierto en Inkwell por el miembro ${e.detail.operator}, con sesión iniciada por ${e.detail.signIn} el ${stamp(e.at)}${client(e, t)}`,
    ))
  return [...inApp, ...provider, ...standard]
}
function accessLine(envelope: Envelope, signer: number, t: Translation) {
  const at = forSigner(envelope, signer, ['signer.access_code_verified'])[0]?.at, rejected = forSigner(envelope, signer, ['signer.access_code_rejected']).length
  const result = at ? `${t('Access code: entered at', 'Código de acceso: introducido el')} ${stamp(at)}`
    : t('Access code: required, never entered', 'Código de acceso: obligatorio, no introducido')
  return result + (rejected ? ` (${rejected} ${t('incorrect', 'incorrectos')})` : '')
}
/** SIGNX-002: the adopted signature and how it was made: a typed name in its style, a drawn or uploaded image with its
 * fingerprint, a member's saved mark reused (ROUTE-009), or wet ink on paper (SIGNX-008). */
function adoptionLines(envelope: Envelope, signer: number, t: Translation) {
  const s = envelope.signers[signer]
  if (s.paper?.status === 'accepted') return [t('Signed on paper (wet ink)', 'Firma manuscrita en papel'), t('Adopted signature: handwritten on the paper scan', 'Firma adoptada: manuscrita en el escaneo')]
  const signed = forSigner(envelope, signer, ['signer.signed']).at(-1), saved = signed?.detail.saved === true || signed?.detail.adoption === 'saved' ? signed!.detail.operator as string : undefined
  const lines = envelope.fields.filter(f => f.signer === signer && ['signature', 'initials'].includes(f.type) && s.values?.[f.id]).map(field => {
    const initials = field.type === 'initials'
    const adoption = initials ? s.initialsAdoption ?? { method: 'typed' as const, style: 'sans' as const } : adoptionOf(envelope, signer)
    const reused = initials ? signed?.detail.initialsSaved === true ? signed.detail.operator as string : undefined : saved
    const description = describeAdoption(adoption, reused)
    const styles = { sans: 'sin serifas en cursiva', serif: 'con serifas en cursiva', 'serif-bold': 'con serifas en negrita cursiva' }
    const mark = adoption.method === 'typed'
      ? `${initials ? 'iniciales escritas' : 'nombre escrito'}, estilo ${styles[adoption.style ?? 'sans']}`
      : `${adoption.method === 'drawn' ? 'marca dibujada' : 'imagen cargada'}, ${adoption.mediaType === 'image/png' ? 'PNG' : 'JPEG'} SHA-256 ${adoption.sha256}`
    return t(
      `Adopted ${field.type} (${field.label}): "${s.values![field.id]}", ${initials ? description.replace(/signature/g, 'initials').replace('typed name', 'typed initials') : description}`,
      `${initials ? 'Iniciales adoptadas' : 'Firma adoptada'} (${field.label}): "${s.values![field.id]}", ${mark}${reused ? ` (marca guardada por el miembro ${reused} y reutilizada)` : ''}`)
  })
  if (s.signingTimeZone) lines.push(t(
    `Date signed time zone: ${s.signingTimeZone} (from signing instant ${s.signedAt})`,
    `Zona horaria de la fecha de firma: ${s.signingTimeZone} (instante de firma: ${s.signedAt})`))
  return lines
}

/** ROUTE-007: host attestation is evidence of what the host said, never a provider verification. */
function inPersonLines(envelope: Envelope, signer: number, t: Translation) {
  return forSigner(envelope, signer, ['signer.in_person_hosted']).flatMap(e => {
    const host = e.detail.host as { id: string; name: string; email: string }, screen = e.detail.screen as { width: number; height: number }
    return [t(`Signed in person, hosted by ${host.name} <${host.email}> (${host.id}); identity attested by the host, not verified by Inkwell`, `Firma presencial con ${host.name} <${host.email}> (${host.id}) como anfitrión; identidad atestiguada por el anfitrión, sin verificación de Inkwell`), t(`Host sign-in: ${e.detail.signIn}; attestation: ${e.detail.method === 'government-photo-id' ? 'government photo ID' : 'personally known to me'} at ${stamp(e.at)}${client(e, t)}`, `Sesión del anfitrión: ${e.detail.signIn}; comprobación: ${e.detail.method === 'government-photo-id' ? 'documento oficial con foto' : 'conocimiento personal'} el ${stamp(e.at)}${client(e, t)}`), t(`Device (as reported by the browser): ${e.detail.userAgent || 'not recorded'}; screen ${screen.width} x ${screen.height}`, `Dispositivo (según el navegador): ${e.detail.userAgent || 'sin registro'}; pantalla ${screen.width} x ${screen.height}`)]
  })
}

/** PREP-003: source is reported provenance, never a verified seal or provider assertion. */
function stampLine(evidence: StampEvidence, t: Translation) {
  const { supplier } = evidence
  return `${t('Stamp', 'Sello')} (${evidence.label}): ${evidence.mediaType === 'image/png' ? 'PNG' : 'JPEG'} SHA-256 ${evidence.sha256}, ${supplier.kind}${supplier.kind === 'sender/API prefill' ? ` (${t('source:', 'fuente:')} ${supplier.source}; ${t('read-only:', 'solo lectura:')} ${supplier.readOnly ? t('yes', 'sí') : 'no'})` : ''}; ${t('a supplied image, not a verified seal', 'imagen aportada, sin verificación del sello')}`
}

/** PREP-011: every placement is bound to the signing event and reported in page fractions. */
function placedLines(envelope: Envelope, signer: number, t: Translation) {
  const s = envelope.signers[signer]
  if (!envelope.freeForm || !s.signedAt) return []
  return envelope.fields.filter(field => field.signer === signer).map(field => {
    const method = field.type === 'signature' ? adoptionOf(envelope, signer).method : field.type === 'initials' ? s.initialsAdoption?.method ?? 'typed' : field.type === 'date_signed' ? 'server-generated' : 'entered'
    return `${t('Placed', 'Campo colocado')} ${field.type} (${field.label}): ${t('page', 'página')} ${field.page + 1}; ${t('position', 'posición')} ${field.x.toFixed(4)}, ${field.y.toFixed(4)}; ${t('size', 'tamaño')} ${field.width.toFixed(4)} x ${field.height.toFixed(4)}; ${t('value', 'valor')} "${displayFieldValue(field, s.values?.[field.id] ?? '')}"; ${t('adoption', 'adopción')} ${method}; ${t('at', 'el')} ${stamp(s.signedAt!)}`
  })
}
