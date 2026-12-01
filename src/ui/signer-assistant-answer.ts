import type { PdfPassage } from './pdf-viewer'

const normalize = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const commonWords = new Set(`a an and are can could do does for from how i in is it me must of on or please say
  should tell that the their there this to what when where which who will with would you about agreement contract document
  period plazo time long length many much days dias need required requirement require give before after section clause mean means meaning significa
  a al con como cual cuanto cuanta cuantos cuantas cuando de del dice el en es esta este hay la las lo los me para por
  pide que se si son su un una y debo debe deben exige exigen contrato acuerdo documento`.split(/\s+/))
const aliases = new Map(Object.entries({
  termination: /^(?:terminat\w*|terminar|terminacion|finalizacion|rescision|rescind\w*|cancel\w*)$/,
  notice: /^(?:notic\w*|notif\w*|preaviso|aviso)$/,
  payment: /^(?:pay\w*|paga\w*|pagos?|abono)$/,
  invoice: /^(?:invoic\w*|factur\w*)$/,
  renew: /^(?:renew\w*|renov\w*)$/,
  fee: /^(?:fees?|tarifas?|cuotas?)$/,
}))

function terms(value: string) {
  const words = normalize(value).match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter(word => !commonWords.has(word)).map(word => {
    for (const [term, variants] of aliases) if (variants.test(word)) return term
    return word.length > 4 ? word.replace(/s$/, '') : word
  }))
}

export function requestedHelp(question: string) {
  const text = normalize(question).replace(/^[^\p{L}]+/u, '')
  if (/\b(?:legal advice|asesoria legal|consejo legal|(?:should (?:i|we)|deberia|me conviene) (?:firmar|sign|accept|aceptar)|(?:is (?:this|it) (?:legal|enforceable)|es legal))\b/.test(text)) return 'advice'
  const action = '(?:e-?sign|sign|initial|fill(?: in| out)?|complete|submit|accept|add (?:my|a) signature|firmar?|rellenar?|completar?|enviar?|aceptar?)'
  if (new RegExp(`^(?:(?:please|(?:can|could|would|will) you|i (?:want|need) you to|por favor|puedes|podrias)\\s+)*${action}\\b|\\b${action}\\b.{0,60}\\b(?:for me|on my behalf|por mi|en mi nombre)\\b`).test(text)) return 'action'
  return 'document'
}

/** Quote the closest passage containing every material term, or abstain. Document text is only evidence. */
export function answerFromPdf(question: string, passages: PdfPassage[]) {
  const query = terms(question)
  if (!query.size) return undefined
  let match: PdfPassage | undefined
  for (const passage of passages) {
    const words = terms(passage.text)
    if ([...query].every(term => words.has(term)) && (!match || passage.text.length < match.text.length)) match = passage
  }
  return match
}
