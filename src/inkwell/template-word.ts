import { download } from './blobs'
import { documentFields } from './document-fields'
import { stageBytes } from './documents'
import { insist, sha256, type Env, type Field } from './model'
import { parsePdf } from './pdf'
import { wordPdf } from './word-converter'
import { wordSource } from './word-merge'

export type WordTemplate = { filename: string; sha256: string }
export const wordPdfName = (filename: string) => filename.replace(/\.docx$/i, '.pdf')

export async function wordTemplateFields({ document, pageSizes }: Awaited<ReturnType<typeof parsePdf>>, saved?: Field[]) {
  const fields = await documentFields(document, pageSizes)
  if (!saved) return fields
  insist(saved.length === fields.length && fields.every((f, i) => f.type === saved[i].type && f.signer === saved[i].signer && f.name === saved[i].name),
    'The generated agreement must keep the Word template’s signing tags in the same order. Place signing tags outside repeating and conditional sections.')
  return fields.map((f, i) => ({ ...f, id: saved[i].id }))
}

export async function previewWordTemplate(env: Env, input: Record<string, unknown>) {
  const source = wordSource(input), bytes = await wordPdf(env, source.bytes, input.merge)
  await parsePdf(bytes)
  return download(bytes, wordPdfName(source.filename))
}

export async function readWordTemplate(env: Env, id: string, word: WordTemplate) {
  const { results } = await env.DB.prepare('SELECT part,data FROM iw_template_word_blobs WHERE template_id=? ORDER BY part').bind(id).all<{ part: number; data: number[] | ArrayBuffer }>()
  insist(results.length > 0 && results.every((row, i) => row.part === i), 'The stored Word template is incomplete.', 503)
  const chunks = results.map(row => new Uint8Array(row.data))
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  insist(await sha256(bytes) === word.sha256, 'The stored Word template failed its SHA-256 integrity check.', 503)
  return bytes
}

export async function wordTemplateWrites(env: Env, id: string, bytes: Uint8Array) {
  const upload = await stageBytes(env, bytes)
  return [
    env.DB.prepare('DELETE FROM iw_template_word_blobs WHERE template_id=?').bind(id),
    env.DB.prepare('INSERT INTO iw_template_word_blobs(template_id,part,data) SELECT ?,part,data FROM iw_blob_staging WHERE id=?').bind(id, upload),
    env.DB.prepare('DELETE FROM iw_blob_staging WHERE id=?').bind(upload),
  ]
}
