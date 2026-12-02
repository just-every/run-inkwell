import { mkdir, writeFile } from 'node:fs/promises'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import settings from './local-answers.json' with { type: 'json' }

const document = await PDFDocument.create()
const page = document.addPage([612, 792])
const regular = await document.embedFont(StandardFonts.Helvetica)
const bold = await document.embedFont(StandardFonts.HelveticaBold)
const [red, green, blue] = settings.PRIMARY_COLOR.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)

page.drawRectangle({ x: 0, y: 670, width: 612, height: 122, color: rgb(red, green, blue) })
page.drawText(settings.APP_NAME, { x: 48, y: 732, size: 28, font: bold, color: rgb(1, 1, 1) })
page.drawText('Regional carrier rate confirmation', { x: 48, y: 700, size: 15, font: regular, color: rgb(1, 1, 1) })

const terms = [
  'Training sample for dispatch use',
  'Lane: Columbus, OH to Dayton, OH',
  'Equipment: 53 ft dry van',
  'Freight: 14 pallets of packaged goods',
  'Agreed linehaul: $675',
  'Dispatch supplies the assigned load number and pickup appointment.',
  'Contact your Northwind Freight dispatcher before signing if details differ.',
]
terms.forEach((line, index) => page.drawText(line, { x: 48, y: 627 - index * 29, size: 13, font: regular }))
page.drawText('Carrier representative signature', { x: 48, y: 340, size: 13, font: bold })
page.drawLine({ start: { x: 48, y: 278 }, end: { x: 350, y: 278 }, thickness: 1 })

await mkdir('exports', { recursive: true })
await writeFile('exports/northwind-rate-confirmation.pdf', await document.save(), { mode: 0o600 })
console.log('Wrote exports/northwind-rate-confirmation.pdf')
