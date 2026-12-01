import { PDFDocument, StandardFonts } from 'pdf-lib'

export const parties = [
  { role: 'Client', name: 'Mara Quinn', email: 'mara@harbour.example' },
  { role: 'Service provider', name: 'Theo Park', email: 'theo@harbour.example' },
]

export const targets = [
  { page: 0, signer: 0, type: 'signature', x: 180, y: 590, width: 210, height: 28 },
  { page: 0, signer: 0, type: 'date_signed', x: 180, y: 634, width: 120, height: 18 },
  { page: 0, signer: 0, type: 'full_name', x: 180, y: 674, width: 165, height: 18 },
  { page: 1, signer: 1, type: 'signature', x: 180, y: 422, width: 200, height: 28 },
  { page: 1, signer: 1, type: 'date_signed', x: 180, y: 466, width: 100, height: 18 },
  { page: 1, signer: 1, type: 'full_name', x: 180, y: 506, width: 155, height: 18 },
]

export async function unmarkedAgreement({ sharedRole = false } = {}) {
  const document = await PDFDocument.create()
  const font = await document.embedFont(StandardFonts.Helvetica)
  const pages = [document.addPage([612, 792]), document.addPage([612, 792])]
  for (const [index, page] of pages.entries()) {
    const party = parties[index]
    const write = (text, x, y, size = 11) => page.drawText(text, { x, y, size, font })
    write(index ? 'Service agreement - counterpart' : 'Harbour Studio service agreement', 72, 729, 18)
    write('The parties agree to provide and pay for the services described below.', 72, 697)
    write('Signature', 72, 667) // A mention with no nearby rule is not a field.
    page.drawLine({ start: { x: 72, y: 613 }, end: { x: 250, y: 613 }, thickness: 1 }) // An unlabeled rule is not a field.
    write((sharedRole ? 'Witness' : party.role) + ': ' + party.name, 72, index ? 427 : 243, 14)
    if (index) write('Email:' + party.email, 72, 407)
    for (const [place, target] of targets.filter(item => item.page === index).entries()) {
      const baseline = 792 - (target.y + target.height) + 2
      write(['Signature:', 'Date:', 'Printed name:'][place], 72, baseline)
      page.drawLine({ start: { x: target.x, y: baseline }, end: { x: target.x + target.width, y: baseline }, thickness: 1 })
    }
  }
  return document.save()
}

export async function adjacentSigningBlocks() {
  const document = await PDFDocument.create()
  const font = await document.embedFont(StandardFonts.Helvetica)
  const page = document.addPage([612, 792])
  const write = (text, y) => page.drawText(text, { x: 72, y, size: 11, font })
  const signature = y => {
    write('Signature:', y)
    page.drawLine({ start: { x: 180, y }, end: { x: 380, y }, thickness: 1 })
  }
  write(`${parties[0].role}: ${parties[0].name}`, 700)
  signature(680)
  write(parties[1].role + ':', 668)
  write('Name: ' + parties[1].name, 653)
  write('Email: ' + parties[1].email, 637)
  signature(617)
  return document.save()
}
