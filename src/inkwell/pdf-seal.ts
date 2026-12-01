import { readBytes } from './body'
import { insist, Refusal, type Env } from './model'

const maxPdfBytes = 128 * 1024 * 1024
const unavailable = 'The PDF sealing service is unavailable. Try again or contact the sender.'
const configurationError = 'The installation’s PDF sealing service needs configuration.'

export type PdfSeal = { sourceBytes: number; signerCertificateSha256?: string }
export type PdfSealer = (bytes: Uint8Array) => Promise<{ bytes: Uint8Array; signerCertificateSha256: string }>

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
      const signerCertificateSha256 = response.headers.get('inkwell-signer-certificate-sha256') ?? ''
      if (response.status !== 200 || response.headers.get('content-type') !== 'application/pdf' ||
          !/^[a-f0-9]{64}$/.test(signerCertificateSha256)) {
        await response.body?.cancel()
        throw new Refusal(unavailable, 503)
      }
      const sealed = await readBytes(response, maxPdfBytes)
      insist(sealed.length > bytes.length && bytes.every((byte, index) => sealed[index] === byte), unavailable, 503)

      // Check that the incremental revision's byte range covers the entire file outside its CMS value.
      const revision = new TextDecoder('latin1').decode(sealed.subarray(bytes.length))
      const contents = /\/Contents\s*(<[0-9a-fA-F]+>)/.exec(revision)
      const range = /\/ByteRange\s*\[\s*0\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(revision)
      insist(/\/SubFilter\s*\/ETSI\.CAdES\.detached\b/.test(revision) && contents && range, unavailable, 503)
      const start = bytes.length + contents.index + contents[0].length - contents[1].length
      const end = start + contents[1].length
      insist(Number(range[1]) === start && Number(range[2]) === end && Number(range[3]) === sealed.length - end,
        unavailable, 503)
      return { bytes: sealed, signerCertificateSha256 }
    } catch {
      throw new Refusal(unavailable, 503)
    }
  }
}
