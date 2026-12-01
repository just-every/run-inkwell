import type { PDFDocument } from 'pdf-lib'
import { pageTexts } from './pdf-layout'

/** Read visible words in page order, decoding subset fonts such as LibreOffice's. */
export async function documentWords(document: PDFDocument) {
  return (await pageTexts(document)).map(page =>
    page.text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
}
