import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { useState } from 'react'
import { request } from './types'
import { ErrorNotice, useAction } from './feedback'

export function SmsAuthentication({ language = 'en', base, phone, onVerified }: { language?: SigningLanguage; base:string; phone:string; onVerified:()=>Promise<void> }) {
  const t = localized(language)
  const action = useAction(), [sent, setSent] = useState(false), [code, setCode] = useState('')
  return <section className="iw-verify iw-stack" aria-label={t('SMS verification', 'Verificación por SMS')}><h2>{t('Verify your mobile number', 'Verifique su número de móvil')}</h2>
    <p>{t(`Send a one-time code to ${phone}. Enter it before viewing or signing this request.`, `Envíe un código de un solo uso al ${phone}. Introdúzcalo antes de ver o firmar esta solicitud.`)}</p>
    <button type="button" className="iw-primary iw-fit" disabled={action.busy} onClick={()=>void action.run(async()=>{await request(`${base}/code?language=${language}`,{});setSent(true);setCode('')})}>{action.busy?t('Working…', 'Procesando…'):sent?t('Send a new SMS code', 'Enviar otro código SMS'):t('Text me a code', 'Enviarme un código por SMS')}</button>
    {sent&&<form className="iw-stack" onSubmit={event=>{event.preventDefault();void action.run(async()=>{await request(`${base}/verify?language=${language}`,{code});setCode('');await onVerified()})}}>
      <p role="status">{t('Code sent. Check your text messages. It expires in 10 minutes.', 'Código enviado. Revise sus mensajes de texto. Caduca en 10 minutos.')}</p>
      <label>{t('SMS verification code', 'Código de verificación por SMS')}<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event=>setCode(event.target.value)}/></label>
      <button type="submit" className="iw-primary iw-fit" disabled={action.busy}>{action.busy?t('Verifying…', 'Verificando…'):t('Verify code', 'Verificar código')}</button>
    </form>}<ErrorNotice error={action.error}/>
  </section>
}
