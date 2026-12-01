import { localized, type SigningLanguage } from '../inkwell/signing-language'
import { StampInput } from './stamp-input'
import { useId, type RefObject } from 'react'
import { choiceField, selectedOptions, maskedField, markField, validateBusinessValue } from '../inkwell/business-fields'
import type { Field } from './types'

/** PREP-004: the same accessible control on the form and in guided signing. */
const spanishFieldTypes: Record<Field['type'], string> = {
  signature: 'firma', initials: 'iniciales', full_name: 'nombre completo', text: 'texto', date: 'fecha',
  date_signed: 'fecha de firma', checkbox: 'casilla', number: 'número', dropdown: 'lista desplegable',
  radio: 'opción única', checkbox_group: 'grupo de casillas', stamp: 'sello', email: 'correo electrónico',
  company: 'empresa', title: 'cargo', note: 'nota',
}
export const signingFieldType = (field: Field, language: SigningLanguage) =>
  language === 'es' ? spanishFieldTypes[field.type] : field.type.replaceAll('_', ' ')

export function SigningFieldInput({ language = 'en', field, values, disabled, onChange, inputRef, onNext, required = false, hint }: { language?: SigningLanguage; field: Field; values: Record<string, string>; disabled: boolean; onChange: (id: string, value: string) => void; inputRef?: RefObject<HTMLInputElement | HTMLSelectElement | null>; onNext?: () => void; required?: boolean; hint?: string }) {
  const t = localized(language)
  const checkbox = field.type === 'checkbox', errorId = useId()
  let error = ''
  try { validateBusinessValue(field, values[field.id]?.trim() ?? '') } catch (failure) { error = failure instanceof Error ? failure.message : 'Check this value.' }
  const locked = Boolean(field.calculation || field.readOnly || field.type === 'date_signed')
  const details = <><small>{hint ?? `${t('Page', 'Página')} ${field.page + 1} · ${field.calculation ? t('Calculated USD', 'Importe calculado en USD') : signingFieldType(field, language)}`}{locked && t(' · Read-only', ' · Solo lectura')}</small>{field.prefill && <><br /><small>{t('Source (reported by sender/API):', 'Fuente declarada por el remitente o la API:')} {field.prefill.source}. {t('Supplied by the caller, not verified with the CRM.', 'Datos aportados por la parte solicitante, sin verificar con el CRM.')}</small></>}</>
  if (field.type === 'stamp') return <StampInput label={field.label} details={details} value={values[field.id] ?? ''} disabled={disabled} readOnly={locked} required={required} masked={maskedField(field)} inputRef={inputRef} onChange={value => onChange(field.id, value)} />
  if (choiceField(field)) {
    const value = values[field.id] ?? '', selection = selectedOptions(value)
    const errorNotice = error && <small id={errorId} className="iw-error">{error}</small>
    if (field.type === 'dropdown') return <label>{field.label}<span>{details}</span><select ref={inputRef as RefObject<HTMLSelectElement | null>} value={value} required={required && !locked} disabled={disabled || locked} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} onChange={event => onChange(field.id, event.target.value)}><option value="">{t('Choose an option', 'Elija una opción')}</option>{field.options?.map(option => <option key={option} value={option}>{option}</option>)}</select>{errorNotice}</label>
    return <fieldset className="iw-stack" aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}><legend>{field.label}{required ? t(' (required)', ' (obligatorio)') : t(' (optional)', ' (opcional)')}</legend><div>{details}</div>{field.type === 'checkbox_group' && <small>{t('Choose', 'Elija')} {field.minimum === field.maximum ? field.maximum : `${field.minimum ?? 0}–${field.maximum ?? field.options?.length}`} {t('options.', 'opciones.')}</small>}{field.options?.map((option, index) => <label key={option} className="iw-check"><input ref={index === 0 ? inputRef as RefObject<HTMLInputElement | null> : undefined} type={field.type === 'radio' ? 'radio' : 'checkbox'} name={field.type === 'radio' ? errorId : undefined} value={option} required={field.type === 'radio' && required && !locked} disabled={disabled || locked} checked={field.type === 'radio' ? value === option : selection.includes(option)} onChange={event => onChange(field.id, field.type === 'radio' ? option : JSON.stringify(field.options!.filter(item => item === option ? event.target.checked : selection.includes(item))))} />{option}</label>)}{field.type === 'radio' && !required && !locked && <button type="button" disabled={disabled || !value} onClick={() => onChange(field.id, '')}>{t('Clear', 'Borrar')} {field.label}</button>}{errorNotice}</fieldset>
  }
  const input = <input ref={inputRef as RefObject<HTMLInputElement | null>} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} className={markField(field) ? 'iw-typed-signature' : undefined}
    required={required && !locked} readOnly={locked} disabled={disabled || (checkbox && locked)} maxLength={field.type === 'signature' ? 160 : 500}
    type={checkbox ? 'checkbox' : maskedField(field) ? 'password' : ['date', 'date_signed'].includes(field.type) ? 'date' : 'text'} inputMode={field.type === 'number' ? 'decimal' : undefined} autoComplete={field.type === 'signature' ? 'name' : 'off'}
    {...(checkbox ? { checked: values[field.id] === 'true' } : { value: values[field.id] ?? '' })}
    onChange={event => { if (!locked) onChange(field.id, checkbox ? String(event.target.checked) : event.target.value) }}
    onKeyDown={event => { if (onNext && event.key === 'Enter') { event.preventDefault(); onNext() } }} />
  return checkbox ? <label className="iw-check">{input}<span>{field.label}<br />{details}</span></label> : <label>{field.label}<span>{details}</span>{input}{error && <small id={errorId} className="iw-error">{error}</small>}</label>
}
