import { readBytes } from './body'
import { insist, Refusal, type Env } from './model'
import { DOCX_MEDIA_TYPE, mergeWord } from './word-merge'

const MAX_OUTPUT = 10 * 1024 * 1024

/** A private, installation-configured Gotenberg endpoint. The request supplies document bytes only. */
export async function wordPdf(env: Env, source: Uint8Array, values: unknown) {
  const docx = mergeWord(source, values)
  const origin = URL.parse(env.WORD_CONVERTER_URL ?? '')
  const local = env.AUTH_LOCAL === 'true' && origin?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  insist(origin && (origin.protocol === 'https:' || local) && origin.href === origin.origin + '/' && !origin.username && !origin.password && env.WORD_CONVERTER_AUTH, 'Ask an administrator to configure the private Word converter.', 503)
  const body = new FormData()
  body.set('files', new File([new Uint8Array(docx)], 'agreement.docx', { type: DOCX_MEDIA_TYPE }))
  try {
    const response = await fetch(new URL('/forms/libreoffice/convert', origin), {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: { authorization: 'Basic ' + env.WORD_CONVERTER_AUTH },
    })
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/pdf') {
      await response.body?.cancel()
      throw new Error('Conversion failed')
    }
    return await readBytes(response, MAX_OUTPUT)
  } catch {
    throw new Refusal('The private Word converter could not return a PDF. Check the Word file or try again.', 502)
  }
}
