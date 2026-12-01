import { insist, Refusal, type Env } from './model'

export type PdfSeal = { profile: 'PAdES-B-B'; signerCertificateSha256: string }

const sealFailure = 'The installation could not seal the executed PDF. Try again or contact the sender.'
const maxSealBytes = 1024 * 1024

/** The installation's private service appends an incremental PDF signature revision. */
export function pdfSealer(env: Env) {
  if (!env.PDF_SEAL_URL && !env.PDF_SEAL_TOKEN) return undefined
  const url = URL.parse(env.PDF_SEAL_URL ?? '')
  const loopback = url?.protocol === 'http:' && env.AUTH_LOCAL === 'true' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const token = env.PDF_SEAL_TOKEN
  insist(url && (url.protocol === 'https:' || loopback) && !url.username && !url.password &&
    !url.search && !url.hash && token, 'The installation’s PDF sealing settings are incomplete or invalid.', 503)

  return async (original: Uint8Array): Promise<{ bytes: Uint8Array; seal: PdfSeal }> => {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/pdf' },
        body: original as BodyInit,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      })
      const length = Number(response.headers.get('content-length'))
      const signerCertificateSha256 = response.headers.get('inkwell-signer-certificate-sha256') ?? ''
      if (response.status !== 200 || response.headers.get('content-type') !== 'application/pdf' ||
          !/^[a-f0-9]{64}$/.test(signerCertificateSha256) || !Number.isSafeInteger(length) ||
          length <= original.length || length > original.length + maxSealBytes) {
        await response.body?.cancel()
        throw new Refusal(sealFailure, 503)
      }

      const bytes = new Uint8Array(length)
      let offset = 0
      insist(response.body, sealFailure, 503)
      const reader = response.body.getReader()
      try {
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          const chunk = next.value
          insist(offset + chunk.length <= bytes.length, sealFailure, 503)
          // Only the incremental revision may differ from the PDF that Inkwell rendered.
          const prefix = chunk.subarray(0, Math.max(0, original.length - offset))
          insist(prefix.every((byte, i) => original[offset + i] === byte), sealFailure, 503)
          bytes.set(chunk, offset)
          offset += chunk.length
        }
      } catch (error) {
        await reader.cancel()
        throw error
      } finally {
        reader.releaseLock()
      }
      insist(offset === length, sealFailure, 503)

      // Check the framing of the trusted service's revision before committing its bytes.
      const revision = new TextDecoder('latin1').decode(bytes.subarray(original.length))
      const contents = /\/Contents\s*(<[0-9a-fA-F]+>)/.exec(revision)
      const range = /\/ByteRange\s*\[\s*0\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(revision)
      insist(/\/SubFilter\s*\/ETSI\.CAdES\.detached\b/.test(revision) && contents && range, sealFailure, 503)
      const start = original.length + contents.index + contents[0].length - contents[1].length
      const end = start + contents[1].length
      insist(Number(range[1]) === start && Number(range[2]) === end && Number(range[3]) === length - end,
        sealFailure, 503)
      return { bytes, seal: { profile: 'PAdES-B-B', signerCertificateSha256 } }
    } catch {
      throw new Refusal(sealFailure, 503)
    }
  }
}
