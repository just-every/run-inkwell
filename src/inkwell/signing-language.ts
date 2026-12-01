export const signingLanguages = { en: 'English', es: 'Español' } as const
export type SigningLanguage = keyof typeof signingLanguages

export function isSigningLanguage(value: unknown): value is SigningLanguage {
  return value === 'en' || value === 'es'
}

export const signatureConsent = {
  en: 'I have reviewed this document and consent to electronic signatures. I intend my entries to be my legally binding signature.',
  es: 'He revisado este documento y doy mi consentimiento para firmar electrónicamente. Quiero que los datos que introduzco constituyan mi firma legalmente vinculante.',
}

export const disclosureConsent = {
  en: 'I have read the electronic record and signature disclosure and agree to receive documents and sign electronically.',
  es: 'He leído el aviso sobre registros y firmas electrónicas y acepto recibir documentos y firmar electrónicamente.',
}

export const recipientDisclosureConsent = {
  en: 'I have read the disclosure and agree to receive and act on these electronic records.',
  es: 'He leído el aviso y acepto recibir estos registros electrónicos y actuar sobre ellos.',
}

export const localized = (language?: SigningLanguage) => (english: string, spanish: string) => language === 'es' ? spanish : english
