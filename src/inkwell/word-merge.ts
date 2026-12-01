import Docxtemplater from 'docxtemplater'
import PizZip from 'pizzip'
import { insist, object, Refusal, text } from './model'

export const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MAX_SOURCE = 1024 * 1024
const MAX_PACKAGE = 16 * 1024 * 1024
const MAX_ROWS = 100
const MAX_CENTS = 100_000_000_000_000
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export function wordSource(value: unknown) {
  const input = object(value), filename = text(input.filename, 'a DOCX filename', 240)
  insist(!/[\x00-\x1f/\\]/.test(filename) && filename.toLowerCase().endsWith('.docx'), 'Choose a DOCX filename.')
  const base64 = input.docxBase64
  insist(typeof base64 === 'string' && base64.length > 0 && base64.length <= Math.ceil(MAX_SOURCE / 3) * 4, 'Provide a base64 DOCX no larger than 1 MiB.')
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0)) }
  catch { throw new Refusal('Provide a valid base64 DOCX.') }
  insist(bytes.length <= MAX_SOURCE, 'Provide a DOCX no larger than 1 MiB.')
  return { filename, bytes }
}

const dollars = (cents: number) => usd.format(cents / 100)

function pricing(rows: unknown) {
  insist(rows !== undefined && rows !== null, 'Missing required Word merge value: lineItems.')
  insist(Array.isArray(rows) && rows.length <= MAX_ROWS, 'Provide up to 100 lineItems for usdTotal.')
  let total = 0
  const items = new Map<Record<string, unknown>, { unitPriceUsd: string; lineTotalUsd: string }>()
  rows.forEach((value, index) => {
    const row = object(value), { quantity, unitPriceCents } = row
    insist(typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 0, `Provide a whole-number quantity for lineItems row ${index + 1}.`)
    insist(typeof unitPriceCents === 'number' && Number.isSafeInteger(unitPriceCents) && unitPriceCents >= 0 && unitPriceCents <= MAX_CENTS, `Provide whole USD cents in unitPriceCents for lineItems row ${index + 1}.`)
    const subtotal = quantity * unitPriceCents
    total += subtotal
    // Bound cent values below the point at which converting to decimal dollars can round a cent away.
    insist(total <= MAX_CENTS, 'The USD total is too large.')
    items.set(row, { unitPriceUsd: dollars(unitPriceCents), lineTotalUsd: dollars(subtotal) })
  })
  return { items, usdTotal: dollars(total) }
}

export function mergeWord(bytes: Uint8Array, value: unknown) {
  const data = object(value ?? {})
  let prices: ReturnType<typeof pricing> | undefined
  let message: string | undefined
  let work = 0, inserted = 0
  try {
    const zip = new PizZip(bytes)
    const entries = Object.values(zip.files)
    insist(entries.length <= 512 && zip.file('word/document.xml'), 'Choose a valid Word DOCX template.')
    // PizZip keeps the expanded entry size from the central directory until the entry is opened.
    const expanded = entries.reduce((size, entry) => {
      if (entry.dir) return size
      const { _data } = entry as unknown as { _data: { uncompressedSize: number } }
      insist(Number.isSafeInteger(_data.uncompressedSize) && _data.uncompressedSize >= 0, 'The Word template archive is invalid.')
      return size + _data.uncompressedSize
    }, 0)
    insist(expanded <= MAX_PACKAGE, 'The Word template archive is too large.')
    const contentTypes = zip.file('[Content_Types].xml')?.asText() ?? ''
    insist(contentTypes.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') && !/macroenabled|vbaProject/i.test(contentTypes), 'Choose a Word DOCX document without macros.')
    const doc = new Docxtemplater(zip, {
      delimiters: { start: '[[', end: ']]' },
      paragraphLoop: true,
      linebreaks: true,
      syntax: { changeDelimiterPrefix: null },
      errorLogging: false,
      parser(raw) {
        const name = raw.trim()
        insist(identifier.test(name), 'Use simple names in Word merge tags.')
        return {
          get(scope, context) {
            const refuse = (reason: string) => { message ??= reason; throw new Refusal(reason) }
            if (++work > 15_000) refuse('The Word template expands to too many values.')
            if (name === 'usdTotal' || name === 'unitPriceUsd' || name === 'lineTotalUsd') {
              if (context.meta.part.module) return refuse('Use calculated Word prices as text fields.')
              try { prices ??= pricing(data.lineItems) }
              catch (error) { if (error instanceof Refusal) message ??= error.message; throw error }
              if (name === 'usdTotal') return prices.usdTotal
              const amount = prices.items.get(scope)?.[name]
              if (amount !== undefined) return amount
              if (context.num === 0) return refuse(`Use ${name} inside a lineItems row.`)
              return undefined
            }
            const field: unknown = scope && typeof scope === 'object' && Object.hasOwn(scope, name) ? scope[name] : undefined
            const section = context.meta.part.module === 'loop'
            if (field === undefined || field === null || (typeof field === 'string' && !field.trim())) {
              if (context.num === 0) refuse(`Missing required Word merge value: ${name}.`)
              return undefined
            }
            if (section) {
              if (typeof field === 'boolean') return field
              if (Array.isArray(field) && field.length <= MAX_ROWS && field.every(row => row && typeof row === 'object' && !Array.isArray(row))) return field
              return refuse(`Provide a boolean or up to ${MAX_ROWS} rows for Word section ${name}.`)
            }
            if (context.meta.part.module) return refuse('Use text merge fields and repeating or conditional sections in a Word template.')
            if (typeof field === 'string' && field.length <= 4000 && !/[{}\x00-\x08\x0b\x0c\x0e-\x1f]/.test(field)) {
              inserted += field.length
              if (inserted > MAX_PACKAGE / 8) refuse('The Word template expands to too much text.')
              return field
            }
            if (typeof field === 'number' && Number.isFinite(field) || typeof field === 'boolean') return String(field)
            return refuse(`Provide a plain text, number or boolean value for ${name}.`)
          },
        }
      },
    })
    doc.render(data)
    const rendered = doc.getZip().generate({ type: 'uint8array', compression: 'DEFLATE' })
    insist(rendered.length <= MAX_PACKAGE, 'The generated Word document is too large.')
    return rendered
  } catch (error) {
    if (error instanceof Refusal) throw error
    throw new Refusal(message ?? 'The DOCX could not be merged. Check the Word file and its merge tags.')
  }
}
