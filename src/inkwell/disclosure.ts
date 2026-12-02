import { insist, type Signer, type ConsumerDisclosure } from './model'
import type { SigningLanguage } from './signing-language'

/** SIGNX-005: the installation's electronic record and signature disclosure under ESIGN and UETA. Every signer agrees
 * to it before first signing; the version and the fingerprint of these exact words go into the record. A changed text
 * is a new version. */
export const disclosure = {
  version: 'inkwell-esign-2026-10-19',
  title: 'Electronic record and signature disclosure',
  sections: [
    { heading: 'Electronic records and signatures', body: 'The sender of this request asks you to receive this document and sign it electronically instead of on paper. If you agree, your electronic signature has the same effect as your handwritten signature, and the documents and notices for this request are given to you electronically.' },
    { heading: 'Getting a paper copy', body: 'You may ask the sender for a paper copy of any document in this request at any time, before or after signing, by replying to their invitation email. Asking for a paper copy does not withdraw your consent.' },
    { heading: 'Withdrawing your consent', body: 'You may withdraw your consent to electronic records and signatures before you sign, with Withdraw consent on this page. Withdrawing stops this request: nobody later in the order is invited and the sender is told. Withdrawing does not undo a signature you already gave.' },
    { heading: 'Keeping your contact details current', body: 'The sender reaches you at the email address this request was sent to. If it changes, tell the sender by replying to their invitation email.' },
    { heading: 'Hardware and software you need', body: 'A current version of Chrome, Edge, Firefox or Safari with JavaScript and cookies turned on; access to the email account this request was sent to; and a PDF reader, storage or a printer to keep copies of the documents.' },
  ],
} as const

const spanishDisclosure = {
  version: `${disclosure.version}.es`,
  title: 'Aviso sobre registros y firmas electrónicas',
  sections: [
    { heading: 'Registros y firmas electrónicas', body: 'La persona que le envía esta solicitud le pide que reciba y firme este documento electrónicamente en lugar de hacerlo en papel. Si acepta, su firma electrónica tiene el mismo efecto que su firma manuscrita y recibirá por vía electrónica los documentos y avisos de esta solicitud.' },
    { heading: 'Cómo obtener una copia en papel', body: 'Puede pedir a la persona remitente una copia en papel de cualquier documento de esta solicitud en cualquier momento, antes o después de firmar, respondiendo al correo de invitación. Pedir una copia en papel no retira su consentimiento.' },
    { heading: 'Cómo retirar su consentimiento', body: 'Antes de firmar, puede retirar su consentimiento para usar registros y firmas electrónicas con la opción Retirar consentimiento de esta página. Al retirarlo, esta solicitud se detiene: no se invita a las personas que siguen en el orden de firma y se avisa a la persona remitente. Retirar el consentimiento no anula una firma que ya haya dado.' },
    { heading: 'Cómo mantener sus datos de contacto al día', body: 'La persona remitente se comunica con usted en la dirección de correo a la que se envió esta solicitud. Si cambia de dirección, avísele respondiendo al correo de invitación.' },
    { heading: 'Equipo y programas necesarios', body: 'Necesita una versión actual de Chrome, Edge, Firefox o Safari con JavaScript y las cookies habilitados, acceso a la cuenta de correo a la que se envió esta solicitud y un lector de PDF, espacio de almacenamiento o una impresora para guardar copias de los documentos.' },
  ],
}

export const recipientLanguage = (signer: Signer): SigningLanguage =>
  signer.signingLanguage ?? signer.disclosure?.language ?? (signer.disclosure ? 'en' : signer.language ?? 'en')

/** ROUTE-007: the hosted version gives direct sender contact instead of an invitation that was never sent.
 * Its version binds the recorded sender contact; the complete displayed words are fingerprinted on agreement. */
export function disclosureFor(signer?: Signer, addition?: ConsumerDisclosure, language: SigningLanguage = 'en') {
  const base = baseDisclosure(signer, language)
  const heading = language === 'es' ? 'Aviso adicional de la persona remitente' : 'Additional disclosure from the sender'
  return addition ? { ...base, version: `${base.version}.account-${addition.version}`, sections: [...base.sections, { heading, body: addition.text }] } : base
}
function baseDisclosure(signer: Signer | undefined, language: SigningLanguage) {
  const base = language === 'es' ? spanishDisclosure : disclosure
  if (!signer?.inPerson) return base
  const sender = signer.hostedSender
  insist(sender, 'The host must open this in-person signing request.', 403)
  const contact = `${sender.name} <${sender.email}>`
  if (language === 'es') {
    const [records, paper, withdrawal, details, equipment] = spanishDisclosure.sections
    return { version: `${sender.version}.es`, title: base.title, sections: [
      records,
      { ...paper, body: `Puede pedir directamente a la persona remitente, ${contact}, una copia en papel de cualquier documento de esta solicitud en cualquier momento, antes o después de firmar. La persona anfitriona puede ayudarle a ponerse en contacto. Pedir una copia en papel no retira su consentimiento.` },
      { ...withdrawal, body: `${withdrawal.body} También puede comunicarse directamente con la persona remitente, ${contact}, para retirar su consentimiento.` },
      { ...details, body: `La persona remitente, ${contact}, usa la dirección de correo registrada para enviarle su copia final. Comuníquese directamente para actualizar sus datos. La persona anfitriona puede ayudarle. Esta solicitud presencial no envía una invitación por correo.` },
      { ...equipment, body: 'Necesita una versión actual de Chrome, Edge, Firefox o Safari en el dispositivo de la persona anfitriona, con JavaScript y las cookies habilitados, acceso a su cuenta de correo registrada y un lector de PDF, espacio de almacenamiento o una impresora para guardar copias.' },
    ] }
  }
  return { version: sender.version, title: disclosure.title, sections: disclosure.sections.map(section => {
    if (section.heading === 'Getting a paper copy') return { ...section, body: `You may ask the sender, ${contact}, directly for a paper copy of any document in this request at any time, before or after signing. Your host can help you reach them. Asking for a paper copy does not withdraw your consent.` }
    if (section.heading === 'Withdrawing your consent') return { ...section, body: `${section.body} You can also contact the sender, ${contact}, directly to withdraw your consent.` }
    if (section.heading === 'Keeping your contact details current') return { ...section, body: `The sender, ${contact}, uses the email address recorded for you to send your completed copy. Contact them directly to update your details; your host can help you reach them. No signing invitation is emailed for this in-person request.` }
    if (section.heading === 'Hardware and software you need') return { ...section, body: 'The host’s current version of Chrome, Edge, Firefox or Safari with JavaScript and cookies turned on; access to your recorded email account for the completed copy; and a PDF reader, storage or a printer to keep copies of the documents.' }
    return section
  }) }
}
