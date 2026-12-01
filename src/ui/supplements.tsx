import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { useState } from 'react'
import type { Supplement } from '../inkwell/model'
import { PdfViewer } from './pdf-viewer'
import { command, dateTime, request, type Envelope } from './types'
import { ErrorNotice, useAction } from './feedback'

export type SupplementView = Supplement & { viewedAt?: string; acknowledgedAt?: string }
/** Small extension of the existing document and field panels; all styling comes from the seed's approved controls. */
export function SignerSupplements({ language, documents, base, refresh, canAct }: { language?: SigningLanguage; documents: SupplementView[]; base: string; refresh: () => Promise<void>; canAct: boolean }) {
  const t = localized(language)
  const [opened, setOpened] = useState<string>(), action = useAction()
  const show = async (s: Supplement) => {
    // Fetch and verify server custody before reporting that it opened. The viewer receives these same bytes.
    const response = await fetch(`${base}/supplements/${s.id}/document`, { credentials: 'same-origin' })
    if (!response.ok) { const error = await response.json() as { error?: string }; throw new Error(error.error ?? t('Could not open the supplemental document.', 'No se pudo abrir el documento complementario.')) }
    const url = URL.createObjectURL(await response.blob())
    setOpened(current => { if (current) URL.revokeObjectURL(current.split('|')[1]); return `${s.id}|${url}` })
    await refresh()
  }
  if (!documents.length) return null
  return <section className="iw-callout iw-stack" aria-label={t('Supplemental documents', 'Documentos complementarios')}><h2>{t('Supplemental documents', 'Documentos complementarios')}</h2><p>{t('Reference documents from the sender. These documents are not signed.', 'Documentos de referencia de la persona remitente. Estos documentos no se firman.')}</p>
    {documents.map(s => <div className="iw-stack" key={s.id}><h3>{s.label}</h3><p>{s.pages} {t('page(s)', 'páginas')} · {s.requirement === 'acknowledge' ? t('Acknowledgment required before signing', 'Confirme la recepción antes de firmar') : t('Open before signing', 'Abra antes de firmar')}</p><button type="button" className="iw-fit" disabled={action.busy} onClick={() => void action.run(() => show(s))}>{t('Open', 'Abrir')} {s.label}</button>
      {s.viewedAt && <p role="status">{t('Opened', 'Abierto')} {dateTime(s.viewedAt, language)}</p>}
      {s.acknowledgedAt ? <p role="status">{t('Acknowledged', 'Recepción confirmada')} {dateTime(s.acknowledgedAt, language)}</p> : s.requirement === 'acknowledge' && canAct && <button type="button" className="iw-fit" disabled={action.busy || !s.viewedAt} onClick={() => void action.run(async () => { await request(`${base}/supplements/${s.id}/acknowledge`, { acknowledge: true }); await refresh() })}>{t('I acknowledge', 'Confirmo la recepción de')} {s.label}</button>}
      {opened?.startsWith(`${s.id}|`) && <div role="group" aria-label={`${s.label} document`}><PdfViewer language={language} source={opened.split('|')[1]} /></div>}
    </div>)}<ErrorNotice error={action.error} /></section>
}

export function EnvelopeSupplements({ envelope, editable, refresh }: { envelope: Envelope; editable: boolean; refresh: () => Promise<void> }) {
  const action = useAction(), [label, setLabel] = useState(''), [requirement, setRequirement] = useState('acknowledge'), [file, setFile] = useState<File>(), [inputKey, setInputKey] = useState(0)
  const base = `/api/inkwell/envelopes/${envelope.id}/artifacts`
  return <section className="iw-stack" aria-label="Supplemental documents"><h3>Supplemental documents</h3>
    {(envelope.supplements ?? []).map(s => <div className="iw-stack" key={s.id}><a href={`${base}/supplement-${s.id}`} download>{s.label}</a><p>{s.pages} page(s) · {s.requirement === 'acknowledge' ? 'Acknowledgment required' : 'View required'} · Not signed</p>{editable && <button className="iw-fit" disabled={action.busy} onClick={() => void action.run(async () => { await command('envelope.remove_supplement', { id: envelope.id, supplementId: s.id }); await refresh() })}>Remove {s.label}</button>}</div>)}
    {editable && <form className="iw-stack iw-callout" onSubmit={e => { e.preventDefault(); void action.run(async () => {
      if (!file) throw new Error('Choose a supplemental PDF.')
      const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      await command('envelope.supplement', { id: envelope.id, label, filename: file.name, pdfBase64: btoa(binary), requirement })
      setFile(undefined); setLabel(''); setInputKey(v => v + 1); await refresh()
    }) }}><p>Add reference PDFs before requesting approval. Each is limited to 2 MiB and remains fixed after approval.</p><label>Supplement label<input required value={label} maxLength={100} onChange={e => setLabel(e.target.value)} /></label><label>Supplemental PDF<input key={inputKey} required type="file" accept="application/pdf" onChange={e => setFile(e.target.files?.[0])} /></label><label>Recipient requirement<select value={requirement} onChange={e => setRequirement(e.target.value)}><option value="acknowledge">Acknowledge before signing</option><option value="view">Open before signing</option></select></label><button className="iw-fit" disabled={action.busy}>Add supplemental document</button></form>}
    <ErrorNotice error={action.error} /></section>
}
