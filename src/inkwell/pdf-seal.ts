import { readBytes } from './body'
import { insist, Refusal, type Env } from './model'

const maxPdfBytes = 128 * 1024 * 1024
const unavailable = 'The PDF sealing service is unavailable. Try again or contact the sender.'
const configurationError = 'The installation’s PDF sealing service needs configuration.'

export type PdfSealer = (bytes: Uint8Array) => Promise<Uint8Array>

/** The installation selects the endpoint and holds the transport credential. The signing key stays in the service. */
export function pdfSealer(env: Env): PdfSealer | undefined {
  const { INKWELL_PDF_SEAL_URL: address, INKWELL_PDF_SEAL_TOKEN: token } = env
  if (!address && !token) return undefined
  insist(address && token && /^[a-f0-9]{64}$/.test(token), configurationError, 503)
  const url = URL.parse(address)
  const local = env.AUTH_LOCAL === 'true' && ['127.0.0.1', 'localhost', '[::1]'].includes(url?.hostname ?? '')
  insist(url && (url.protocol === 'https:' || local && url.protocol === 'http:') &&
    url.pathname === '/seal' && !url.username && !url.password && !url.search && !url.hash, configurationError, 503)
  return async bytes => {
    insist(bytes.length < maxPdfBytes, 'The executed PDF exceeds the sealing service’s size limit.', 413)
    try {
      const response = await fetch(url.href, {
        method: 'POST',
        headers: { 'content-type': 'application/pdf', authorization: `Bearer ${token}` },
        body: bytes as Uint8Array<ArrayBuffer>,
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      })
      if (response.status !== 200 || response.headers.get('content-type') !== 'application/pdf') {
        await response.body?.cancel()
        throw new Refusal(unavailable, 503)
      }
      const sealed = await readBytes(response, maxPdfBytes)
      // The service adds an incremental PDF revision. Distinct bytes or an unsigned echo cannot replace the document.
      insist(sealed.length > bytes.length && bytes.every((byte, index) => sealed[index] === byte), unavailable, 503)
      return sealed
    } catch {
      throw new Refusal(unavailable, 503)
    }
  }
}
