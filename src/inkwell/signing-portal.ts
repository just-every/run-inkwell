import branding from '../branding.json'
import { fontHead } from '../base/font-head'
import { rejectedResponse } from '../base/rejected-response'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import { themeFrame } from '../base/theme-frame'
import { operatorAuth, type Bindings } from '../auth.server'
import firstRun from '../first-run.json'

const content = (firstRun as typeof firstRun & { content?: { about?: string; email?: string } }).content

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))

export async function signingPortalResponse(request: Request, env: Bindings): Promise<Response | null> {
  if (new URL(request.url).pathname !== '/' || env.RER_DEMO === '1' || !admitted(request, env.AUTH_ORIGIN)) return null
  if (!content || !await baseOwnerClaim(env.DB)) return null

  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-rer-document': 'signing-portal' }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return rejectedResponse(request, new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } }))
  }
  const frame = await themeFrame({ href: '/frame.css', productName: branding.name, accentColor: branding.primaryColor })
  const signedIn = request.headers.has('cookie') && await operatorAuth(env).getSession(request)
  const support = content.email
    ? `Email <a href="mailto:${escape(encodeURIComponent(content.email).replace('%40', '@'))}">${escape(content.email)}</a> for signing help or to request a new invitation.`
    : 'Contact the person who sent your agreement for signing help or to request a new invitation.'
  const body = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agreements · ${escape(branding.name)}</title>${fontHead}${frame.head}</head><body><main>${frame.brand}
    <h1>Sign and verify agreements</h1>
    ${content.about ? `<p>${escape(content.about)}</p>` : ''}
    <p>To sign an agreement, open the private invitation from the sender. You can sign without a staff account.</p>
    <p>${support}</p>
    <h2>Already have a signed PDF?</h2>
    <p><a href="/verify">Verify a signed document</a></p>
    <h2>Staff workspace</h2>
    <p>${signedIn ? '<a href="/app">Open workspace</a>' : '<a href="/signin?returnTo=%2Fapp">Staff sign in</a>'}</p>
    </main></body></html>`
  return new Response(request.method === 'HEAD' ? null : body, { headers: {
    ...headers, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; ${frame.policy}`,
  } })
}
