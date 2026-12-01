import { localized, type SigningLanguage } from '../inkwell/signing-language'
// DELIV-007: a recipient's completed copy, signed out. The link from the completion email opens only after a code
// sent to that recipient's own mailbox; then the executed PDF and certificate download here.
import { useEffect, useState } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { dateTime, request } from './types'
import { ErrorNotice, useAction } from './feedback'
import { Check } from './marks'
import { Brand } from './shell'

type CopyView = { language: SigningLanguage; documents?:{index:number;filename:string}[]; title: string; completedAt?: string; recipient: { name: string; email: string; role: 'signer' | 'copy' }; verified: boolean }
export function CompletedCopy({ token }: { token: string }) {
  const [view, setView] = useState<CopyView>()
  const [codeSent, setCodeSent] = useState(false)
  const [code, setCode] = useState('')
  const action = useAction(), base = `/api/copy/${encodeURIComponent(token)}`
  async function refresh() { setView(await request<CopyView>(base)) }
  useEffect(() => { void action.run(refresh) }, [token])
  const language = view?.language ?? 'en', t = localized(language)
  return <div className="iw-app iw-signer" lang={language}><HydrationUnit><header className="iw-header"><Brand href="/" /><span className="iw-header-note">{t('Completed copy', 'Copia final')}</span></header></HydrationUnit><main className="iw-main">
    <HydrationUnit><section className="iw-page-heading"><div><p className="iw-eyebrow">{t('Completed', 'Completado')}</p><h1>{view?.title || t('Your completed copy', 'Su copia final')}</h1>{view && <p>{t('For', 'Para')} {view.recipient.name} · {view.recipient.email}{view.completedAt ? ` · ${t('completed', 'completado')} ${dateTime(view.completedAt, language)}` : ''}</p>}</div></section></HydrationUnit>
    <HydrationUnit><section className="iw-panel iw-stack"><ErrorNotice error={action.error} />{!view && !action.error && <p role="status">{t('Loading your completed copy…', 'Cargando su copia final…')}</p>}{!view && action.error && <p>{t('This link could not be opened. Check the link in your email or contact the sender.', 'No se pudo abrir este enlace. Revise el enlace de su correo o comuníquese con la persona remitente.')}</p>}
      {view && !view.verified && <div className="iw-verify iw-stack"><h2>{t('Confirm your email', 'Confirme su correo electrónico')}</h2><p>{t(`We will send a one-time code to ${view.recipient.email}. Enter it to download the executed PDF and its certificate.`, `Le enviaremos un código de un solo uso a ${view.recipient.email}. Introdúzcalo para descargar el PDF firmado y su certificado.`)}</p>
        <button className="iw-primary iw-fit" disabled={action.busy} onClick={() => void action.run(async () => { await request(`${base}/code`, {}); setCodeSent(true) })}>{action.busy ? t('Working…', 'Procesando…') : codeSent ? t('Send a new code', 'Enviar otro código') : t('Email me a code', 'Enviarme un código por correo')}</button>
        {codeSent && <form className="iw-stack" onSubmit={event => { event.preventDefault(); void action.run(async () => { await request(`${base}/verify`, { code }); setCode(''); await refresh() }) }}><p role="status">{t('Code sent. Check your email.', 'Código enviado. Revise su correo electrónico.')}</p><label>{t('Email code', 'Código de correo electrónico')}<input required inputMode="numeric" autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} /></label><button className="iw-primary iw-fit" disabled={action.busy}>{action.busy ? t('Checking…', 'Comprobando…') : t('Open my copy', 'Abrir mi copia')}</button></form>}
      </div>}
      {view?.verified && <div className="iw-callout iw-stack iw-done"><h2><Check />{t('All signatures are complete.', 'Se han completado todas las firmas.')}</h2><p>{t('Keep the executed PDF and certificate for your records.', 'Guarde el PDF firmado y el certificado para sus archivos.')}</p><div className="iw-actions">{(!view.documents||view.documents.length>0)&&<a className="iw-button iw-primary" href={`${base}/artifacts/signed`} download>{t('Download executed PDF', 'Descargar PDF firmado')}</a>}<a className="iw-button" href={`${base}/artifacts/certificate`} download>{t('Download certificate', 'Descargar certificado')}</a></div>{view.documents&&<ul>{view.documents.map(d=><li key={d.index}><a href={`${base}/artifacts/executed-${d.index}`} download>{t('Download', 'Descargar')} {d.filename}</a></li>)}</ul>}</div>}
    </section></HydrationUnit>
  </main></div>
}
