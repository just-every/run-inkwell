import { useState } from 'react'
import type { ShareQuestion } from './comments'
import { pdfPageAnchor, type PdfPassage, type PdfTextReader } from './pdf-viewer'
import type { Field } from './types'
import { answerFromPdf, requestedHelp } from './signer-assistant-answer'

const explanations: Record<Field['type'], [string, string]> = {
  signature: ['Enter your full name, then choose how to adopt your signature.', 'Escribe tu nombre completo y elige cómo adoptar tu firma.'],
  initials: ['Enter the initials you use to mark a document.', 'Escribe las iniciales que usas para marcar un documento.'],
  date_signed: ['The signing date is filled in automatically when you sign.', 'La fecha de firma se completa automáticamente cuando firmas.'],
  full_name: ['Enter your full name.', 'Escribe tu nombre completo.'],
  email: ['Enter an email address.', 'Escribe una dirección de correo electrónico.'],
  company: ['Enter the name of your organization.', 'Escribe el nombre de tu organización.'],
  title: ['Enter your job title or role.', 'Escribe tu cargo o función.'],
  text: ['Enter the information requested by the field label.', 'Escribe la información que pide la etiqueta del campo.'],
  date: ['Choose the date requested by the field label.', 'Elige la fecha que pide la etiqueta del campo.'],
  checkbox: ['Check the box if the statement applies to you.', 'Marca la casilla si la afirmación se aplica a ti.'],
  number: ['Enter the amount in US dollars.', 'Escribe el importe en dólares estadounidenses.'],
  radio: ['Select one of the listed options.', 'Selecciona una de las opciones indicadas.'],
  dropdown: ['Open the list and select one option.', 'Abre la lista y selecciona una opción.'],
  checkbox_group: ['Select the options that apply, following the limits shown by the field.', 'Marca las opciones que correspondan dentro de los límites indicados.'],
  note: ['Read the note the sender added for you.', 'Lee la nota que el remitente añadió para ti.'],
  stamp: ['Provide the stamp requested by the sender.', 'Proporciona el sello que solicita el remitente.'],
}
const netTerm = /\bnet\s+(\d{1,3})\b/i

const copy = {
  en: {
    title: 'Signer assistant', privacy: 'Questions stay in this tab until you share them with the sender.',
    field: 'Field to explain', page: 'Page', locked: 'This field is read-only.',
    calculated: 'This amount is calculated from other fields and updates automatically.',
    question: 'Ask about the document', ask: 'Ask privately', searching: 'Searching the document…',
    scope: 'Searches text in the signing PDF and quotes it in the original language.',
    action: 'I can’t fill fields, submit the document, or sign for you.', advice: 'I can show you what the document says. I can’t give legal advice.',
    noMatch: 'I couldn’t find an answer in the text of the documents you can see.', unavailable: 'Document text is unavailable. Try again once the PDF has loaded.',
    source: 'The document says', net: (days: string) => `“Net ${days}” usually means payment is due within ${days} days.`,
    share: 'Share question with sender', sharing: 'Sharing question…', shared: 'Question shared with the sender in Document comments.',
    shareError: 'The question could not be sent. Try again.',
  },
  es: {
    title: 'Asistente de firma', privacy: 'Las preguntas quedan en esta pestaña hasta que las compartas con el remitente.',
    field: 'Campo que quieres entender', page: 'Página', locked: 'Este campo es de solo lectura.',
    calculated: 'Este importe se calcula a partir de otros campos y se actualiza automáticamente.',
    question: 'Pregunta sobre el documento', ask: 'Preguntar en privado', searching: 'Buscando en el documento…',
    scope: 'Busca en el texto del PDF de firma y muestra citas en el idioma original.',
    action: 'No puedo rellenar campos, enviar el documento ni firmar por ti.', advice: 'Puedo mostrarte lo que dice el documento. No puedo dar asesoramiento legal.',
    noMatch: 'No encontré una respuesta en el texto de los documentos que puedes ver.', unavailable: 'El texto no está disponible. Vuelve a intentarlo cuando cargue el PDF.',
    source: 'El documento dice', net: (days: string) => `«Net ${days}» suele indicar que el pago vence en ${days} días.`,
    share: 'Compartir pregunta con el remitente', sharing: 'Compartiendo pregunta…', shared: 'Pregunta compartida con el remitente en los comentarios.',
    shareError: 'No se pudo enviar la pregunta. Inténtalo de nuevo.',
  },
}

type Answer = { question: string; commandId: string; shared?: boolean } & (
  { kind: 'passage'; passage: PdfPassage } | { kind: 'action' | 'advice' | 'noMatch' | 'unavailable' }
)

export function SignerAssistant({ fields, activeField, reader, shareQuestion }: { fields: Field[]; activeField?: string; reader?: PdfTextReader; shareQuestion?: ShareQuestion }) {
  const [language, setLanguage] = useState<keyof typeof copy>('en')
  const [selected, setSelected] = useState<string>()
  const [draft, setDraft] = useState('')
  const [answer, setAnswer] = useState<Answer>()
  const [searching, setSearching] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  const t = copy[language]
  const field = fields.find(item => item.id === (selected ?? activeField)) ?? fields[0]
  const explanation = field?.calculation ? t.calculated : field?.readOnly ? t.locked : field && explanations[field.type][language === 'es' ? 1 : 0]

  async function ask() {
    const question = draft.trim()
    if (!question) return
    const entry = { question, commandId: crypto.randomUUID() }
    const intent = requestedHelp(question)
    setShareFailed(false)
    if (intent !== 'document') { setAnswer({ ...entry, kind: intent }); return }
    setSearching(true)
    setAnswer(undefined)
    try {
      if (!reader) { setAnswer({ ...entry, kind: 'unavailable' }); return }
      const passage = answerFromPdf(question, await reader.read())
      setAnswer(passage ? { ...entry, kind: 'passage', passage } : { ...entry, kind: 'noMatch' })
    } catch {
      setAnswer({ ...entry, kind: 'unavailable' })
    } finally {
      setSearching(false)
    }
  }

  async function share() {
    if (!answer || !shareQuestion || answer.shared || sharing) return
    setSharing(true)
    setShareFailed(false)
    try {
      await shareQuestion(answer.question, answer.kind === 'passage' ? answer.passage.page : 0, answer.commandId)
      setAnswer({ ...answer, shared: true })
    } catch {
      setShareFailed(true)
    } finally {
      setSharing(false)
    }
  }

  const netDays = answer?.kind === 'passage' ? netTerm.exec(answer.question)?.[1] : undefined
  const explainNet = answer?.kind === 'passage' && netDays && netTerm.exec(answer.passage.text)?.[1] === netDays
  return <section className="iw-stack iw-callout" aria-label={t.title} lang={language}>
    <details className="iw-audit-trail">
      <summary>{t.title}</summary>
      <div className="iw-stack">
        <label>Language / Idioma<select value={language} onChange={event => setLanguage(event.target.value === 'es' ? 'es' : 'en')}>
          <option value="en" lang="en">English</option><option value="es" lang="es">Español</option>
        </select></label>
        {field && <div className="iw-stack">
          <label>{t.field}<select value={field.id} onChange={event => setSelected(event.target.value)}>
            {fields.map(item => <option value={item.id} key={item.id}>{item.label} · {t.page} {item.page + 1}</option>)}
          </select></label>
          <p role="status">{explanation}</p>
        </div>}
        <form className="iw-stack" onSubmit={event => { event.preventDefault(); void ask() }}>
          <label>{t.question}<textarea required autoComplete="off" spellCheck={false} maxLength={1000} rows={2} value={draft} disabled={searching || sharing} onChange={event => setDraft(event.target.value)} /></label>
          <p className="iw-muted">{t.scope}</p>
          <p className="iw-muted">{t.privacy}</p>
          <button type="submit" className="iw-fit" disabled={!draft.trim() || searching || sharing}>{t.ask}</button>
        </form>
        {searching && <p role="status">{t.searching}</p>}
        {answer && <div className="iw-stack" style={{ overflowWrap: 'anywhere' }}>
          <div role="status" className="iw-stack">
            <p><strong>{answer.question}</strong></p>
            {answer.kind === 'passage' ? <>
              {explainNet && <p>{t.net(netDays)}</p>}
              <p>{t.source} · <a href={`#${pdfPageAnchor(answer.passage.page)}`}>{t.page} {answer.passage.page + 1}</a>{answer.passage.heading && ` · ${answer.passage.heading}`}</p>
              <blockquote>{answer.passage.text}</blockquote>
            </> : <p>{t[answer.kind]}</p>}
          </div>
          {answer.shared ? <p role="status">{t.shared}</p> : shareQuestion && <button type="button" className="iw-fit" disabled={sharing} onClick={() => void share()}>{sharing ? t.sharing : t.share}</button>}
          {shareFailed && <p role="alert" className="iw-error">{t.shareError}</p>}
        </div>}
      </div>
    </details>
  </section>
}
