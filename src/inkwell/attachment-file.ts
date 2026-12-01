import { inflateSync } from 'node:zlib'
import { PDFArray, PDFCatalog, PDFName, PDFNumber, PDFPageLeaf, PDFPageTree, PDFParser, PDFRawStream } from 'pdf-lib'
import { insist, Refusal } from './model'

export const maxAttachmentBytes = 2 * 1024 * 1024
export const attachmentTypes = ['application/pdf', 'image/png', 'image/jpeg'] as const
export type AttachmentType = typeof attachmentTypes[number]

const imageLimit = 100_000_000
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value
})

function pngChunks(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a) return
  let expected = 0, palette = false, indexed = false, dataEnded = false
  const compressed: Uint8Array<ArrayBuffer>[] = []
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = data.getUint32(start), type = data.getUint32(start + 4), end = start + 12 + size
    if (end > bytes.length) return
    let crc = 0xffffffff
    for (let i = start + 4; i < end - 4; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    if (((crc ^ 0xffffffff) >>> 0) !== data.getUint32(end - 4)) return
    if (type === 0x49484452) { // IHDR
      if (start !== 8 || size !== 13) return
      const width = data.getUint32(start + 8), height = data.getUint32(start + 12)
      const [depth, color, method, filter, interlace] = bytes.subarray(start + 16, start + 21)
      const channels = [1, 0, 3, 1, 2, 0, 4][color]
      const depths = color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16]
      if (!width || !height || width * height > imageLimit || !channels || !depths.includes(depth) || method || filter || interlace > 1) return
      indexed = color === 3
      const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]]
      for (const [x, y, dx, dy] of passes) {
        const columns = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy)
        if (columns > 0 && rows > 0) expected += rows * (1 + Math.ceil(columns * channels * depth / 8))
      }
    } else if (!expected) return
    else if (type === 0x504c5445) { // PLTE
      if (palette || compressed.length || !size || size > 768 || size % 3) return
      palette = true
    } else if (type === 0x49444154) { // IDAT
      if (dataEnded || (indexed && !palette)) return
      compressed.push(bytes.slice(start + 8, end - 4))
    } else if (type === 0x49454e44) { // IEND
      if (!size && end === bytes.length && compressed.length) return { compressed, expected }
      return
    } else {
      if (!(bytes[start + 4] & 32)) return // Unknown critical chunk.
      if (compressed.length) dataEnded = true
    }
    start = end
  }
}

async function validPng(bytes: Uint8Array) {
  const chunks = pngChunks(bytes)
  if (!chunks) return false
  const reader = new Blob(chunks.compressed).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return size === chunks.expected
    size += value.length
    if (size > chunks.expected) { await reader.cancel(); return false }
  }
}

/** Walk JPEG marker segments and each scan without decoding the pixels. */
function validJpeg(bytes: Uint8Array) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 2, components = 0, scanning = false, scanned = false, samples = false
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      if (!scanning) return false
      samples = true
      at++
      continue
    }
    while (bytes[at] === 0xff) at++
    const marker = bytes[at++]
    if (scanning && (marker === 0 || marker >= 0xd0 && marker <= 0xd7)) { samples = true; continue }
    if (scanning && !samples) return false
    scanning = false
    if (marker === 0xd9) return at === bytes.length && scanned
    if (marker < 0xc0 || marker > 0xfe || marker >= 0xd0 && marker <= 0xd8 || at + 2 > bytes.length) return false
    const size = data.getUint16(at)
    if (size < 2 || at + size > bytes.length) return false
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      if (size < 11 || components) return false
      const height = data.getUint16(at + 3), width = data.getUint16(at + 5)
      components = bytes[at + 7]
      if (!width || !height || width * height > imageLimit || !components || size !== 8 + 3 * components) return false
    } else if (marker === 0xda) {
      const count = bytes[at + 2]
      if (!count || count > components || size !== 6 + 2 * count) return false
      scanning = scanned = true
      samples = false
    }
    at += size
  }
  return false
}

/** Bound the structural streams pdf-lib inflates while parsing. Page content and images stay compressed. */
class AttachmentPdfParser extends PDFParser {
  private remaining = 8 * 1024 * 1024

  protected override parseDictOrStream() {
    const object = super.parseDictOrStream()
    if (!(object instanceof PDFRawStream)) return object
    const type = object.dict.lookup(PDFName.of('Type'))
    if (type !== PDFName.of('ObjStm') && type !== PDFName.of('XRef')) return object
    const raw = object.getContents(), filter = object.dict.lookup(PDFName.of('Filter'))
    const single = filter instanceof PDFArray && filter.size() === 1 ? filter.lookup(0) : filter
    insist(!single || single === PDFName.of('FlateDecode'), 'Unsupported PDF structural stream.')
    insist(this.remaining > 0, 'The PDF structure is too large.')
    const size = single ? inflateSync(raw, { maxOutputLength: this.remaining }).length : raw.length
    this.remaining -= size
    insist(this.remaining >= 0, 'The PDF structure is too large.')
    if (type === PDFName.of('ObjStm')) {
      const count = object.dict.lookup(PDFName.of('N'), PDFNumber).asNumber()
      insist(Number.isInteger(count) && count >= 0 && count <= Math.min(size, 50_000), 'Invalid PDF object stream.')
    } else {
      const index = object.dict.lookupMaybe(PDFName.of('Index'), PDFArray)
      const count = index ? index.asArray().filter((_, i) => i % 2 === 1)
        .reduce((n, value) => n + (value instanceof PDFNumber ? value.asNumber() : NaN), 0)
        : object.dict.lookup(PDFName.of('Size'), PDFNumber).asNumber()
      insist(Number.isInteger(count) && count >= 0 && count <= Math.min(size, 100_000), 'Invalid PDF cross-reference stream.')
    }
    return object
  }
}

async function validPdf(bytes: Uint8Array) {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  if (!/^%PDF-[12]\.\d[\r\n]/.test(decoder.decode(bytes.subarray(0, 12)))) return false
  const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(decoder.decode(bytes.subarray(-512)))
  if (!trailer) return false
  const offset = Number(trailer[1])
  if (!Number.isSafeInteger(offset) || !/^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(decoder.decode(bytes.subarray(offset, offset + 40)))) return false
  const context = await new AttachmentPdfParser(bytes, 1000, true).parseDocument()
  if (context.trailerInfo.Encrypt) return false
  const catalog = context.lookup(context.trailerInfo.Root)
  if (!(catalog instanceof PDFCatalog)) return false
  const root = catalog.Pages()
  const nodes: (PDFPageTree | PDFPageLeaf)[] = [root], seen = new Set<PDFPageTree | PDFPageLeaf>()
  let pages = 0
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (seen.has(node) || nodes.length > 100_000) return false
    seen.add(node)
    if (node instanceof PDFPageLeaf) { pages++; continue }
    for (const child of node.Kids().asArray()) {
      const parsed = context.lookup(child)
      if (!(parsed instanceof PDFPageTree || parsed instanceof PDFPageLeaf)) return false
      nodes.push(parsed)
    }
  }
  return pages > 0
}

export async function verifyAttachmentFile(bytes: Uint8Array, mediaType: string): Promise<AttachmentType> {
  insist(bytes.length, 'Choose a nonempty attachment.')
  insist(bytes.length <= maxAttachmentBytes, 'Each attachment must be at most 2 MiB.', 413)
  try {
    if (mediaType === 'application/pdf' && await validPdf(bytes)) return mediaType
    if (mediaType === 'image/png' && await validPng(bytes)) return mediaType
    if (mediaType === 'image/jpeg' && validJpeg(bytes)) return mediaType
  } catch { /* Report all parser failures as an unsupported file. */ }
  throw new Refusal('Upload a readable, unencrypted PDF, PNG or JPEG. Images must be at most 100 megapixels.', 415)
}
