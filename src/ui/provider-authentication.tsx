import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { useState } from 'react'
import { request } from './types'
import { ErrorNotice, useAction } from './feedback'

export function ProviderAuthentication({ language = 'en', base, method, phone, onVerified }: { language?: SigningLanguage; base: string; method: 'identity' | 'voice' | 'knowledge'; phone?: string; onVerified: () => Promise<void> }) {
  const t = localized(language)
  const action = useAction(), [consent, setConsent] = useState(false), [url, setUrl] = useState<string>(), [started, setStarted] = useState(false), [code, setCode] = useState(''), [dob, setDob] = useState(''), [pending, setPending] = useState(false)
  const identity = method === 'identity', knowledge = method === 'knowledge', hosted = identity || knowledge
  return <section className="iw-verify iw-stack" aria-label={t('Provider verification', 'Verificación del proveedor')}>
    <h2>{identity ? t('Verify your identity', 'Verifique su identidad') : knowledge ? t('Verify with knowledge questions', 'Verifique su identidad con preguntas') : t('Verify by voice call', 'Verifique su identidad por llamada')}</h2>
    <p>{identity ? t('Stripe Identity checks your government photo ID and a matching selfie on its own page. Your full name must match the recipient named above. Inkwell keeps the verification reference, result and name match, never your ID images.', 'Stripe Identity comprueba en su propia página un documento oficial con foto y un autorretrato coincidente. Su nombre completo debe coincidir con el de la persona destinataria indicada arriba. Inkwell conserva la referencia, el resultado y la coincidencia del nombre. Las imágenes de su identificación quedan fuera de Inkwell.') : knowledge ? t('Authenticate asks questions from US public and credit records on its own page. Your name, email and date of birth go to Authenticate with your consent. Inkwell keeps only references and results, never your date of birth, questions or answers. Two failed attempts lock this invitation and notify the sender.', 'Authenticate formula en su página preguntas basadas en registros públicos y de crédito de EE. UU. Con su consentimiento, Authenticate recibe su nombre, correo y fecha de nacimiento. Inkwell solo conserva las referencias y los resultados. Tras dos intentos fallidos, se bloquea esta invitación y se avisa a la persona remitente.') : t(`Twilio calls ${phone} with a code. Inkwell keeps the provider reference and result, never the code.`, `Twilio llama al ${phone} con un código. Inkwell solo conserva la referencia del proveedor y el resultado.`)}</p>
    {knowledge && <label>{t('Date of birth', 'Fecha de nacimiento')}<input type="date" required value={dob} onChange={e=>setDob(e.target.value)} disabled={action.busy}/></label>}
    <label className="iw-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} disabled={action.busy}/>{identity
      ? t('I agree to Stripe Identity verifying my ID and selfie for this signing request.', 'Acepto que Stripe Identity verifique mi documento y mi autorretrato para esta solicitud de firma.')
      : knowledge ? t('I agree to Authenticate using my identity details for knowledge questions for this signing request.', 'Acepto que Authenticate use mis datos de identidad para las preguntas de verificación de esta solicitud de firma.')
      : t('I agree to a Twilio verification call to this number.', 'Acepto recibir una llamada de verificación de Twilio en este número.')}</label>
    <button type="button" className="iw-primary iw-fit" disabled={action.busy || !consent || knowledge && !dob} onClick={() => void action.run(async () => {
      const result = await request<{url?: string}>(`${base}/provider/start`, {consent,...(knowledge?{dateOfBirth:dob}:{})}); setDob(''); setStarted(true); setUrl(result.url); setPending(false); setCode('')
    })}>{started ? t('Start a new verification', 'Iniciar otra verificación') : identity ? t('Start identity verification', 'Iniciar la verificación de identidad') : knowledge ? t('Start knowledge questions', 'Iniciar las preguntas de verificación') : t('Call me with a code', 'Llamarme con un código')}</button>
    {url && <a className="iw-button iw-fit" href={url} target="_blank" rel="noreferrer">{identity?t('Open Stripe verification', 'Abrir la verificación de Stripe'):t('Open Authenticate questions', 'Abrir las preguntas de Authenticate')}</a>}
    <form className="iw-stack" onSubmit={e => { e.preventDefault(); void action.run(async () => {
      try { const result = await request<{pending?: boolean}>(`${base}/provider/check`, hosted ? {} : {code}); setPending(result.pending === true) } finally { setCode(''); await onVerified() }
    }) }}>
      {!hosted && <label>{t('Voice-call code', 'Código por llamada')}<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{4,10}" maxLength={10} value={code} onChange={e => setCode(e.target.value)}/></label>}
      <button className="iw-fit" disabled={action.busy}>{hosted ? t('Check verification result', 'Consultar el resultado de verificación') : t('Verify voice-call code', 'Verificar el código de la llamada')}</button>
    </form>
    {pending && <p role="status">{t('Verification is still waiting for the provider. Complete its steps, then check again.', 'La verificación está a la espera del proveedor. Complete sus pasos y vuelva a comprobar el resultado.')}</p>}
    <ErrorNotice error={action.error}/>
  </section>
}
