import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import agreement from './agreement.json' with { type: 'json' }

export async function tastingPdf() {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([595, 842])
  page.drawText('Harbour & Vine | Private tasting booking', { x: 60, y: 770, size: 18 })
  page.drawText('Example only. Sample booking for eight guests, 6-8 pm.', { x: 60, y: 715, size: 12 })
  page.drawText('The venue team confirms the date and location separately.', { x: 60, y: 691, size: 12 })
  page.drawText('Booking contact signature', { x: 60, y: 470, size: 12 })
  return pdf.save()
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const output = process.argv[2]
  if (!output) throw new Error(`Pass an output path for ${agreement.filename}.`)
  await writeFile(output, await tastingPdf(), { flag: 'wx' })
}
