import { rejectedResponse } from './rejected-response'
// Small structural boundary: adopters supply their real native session service.
// Inkwell extends the shared setup form with an owner-only mail readiness page.
import { fontHead } from './font-head'
import { themeFrame, type FrameTheme } from './theme-frame'
import { mailReadiness, productionMail, saveMailReadiness } from '../inkwell/mail-readiness'
import { Refusal } from '../inkwell/model'
interface Session { operator: { id: string; role: string; displayName: string; email: string } }
// changeDisplayName is optional: without it the owner's name is shown, not edited.
interface OperatorAuth { getSession(request: Request): Promise<Session | null>; changeDisplayName?(request: Request, input: { displayName: string }): Promise<unknown> }
const securityHeaders = () => ({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" })
const failure = (error: string, status: number) => Response.json({ error }, { status, headers: securityHeaders() })

type SetupBindings = { DB: D1Database; AUTH_ORIGIN: string } & Parameters<typeof mailReadiness>[0]

export async function needsFirstRun(bindings: SetupBindings, session: Session): Promise<boolean> {
  return session.operator.role === 'owner' && !await bindings.DB.prepare('SELECT singleton FROM oa_first_run WHERE singleton = 1').first()
}

const redirect = (location: string) => new Response(null, { status: 303, headers: { ...securityHeaders(), location } })
const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!))

type MailReadiness = Awaited<ReturnType<typeof mailReadiness>>

function mailReadinessBody(report: MailReadiness, production: boolean) {
  if (!report) return production
    ? '<p>Set a valid From address for your production mail provider, then return here to check DNS.</p>'
    : '<p>Production email is off. The readiness check applies once you configure a production mail provider.</p>'

  const names = { spf: 'SPF', dkim: 'DKIM', dmarc: 'DMARC' }
  const recordText = (record: { type: string; name: string; value: string }) => `${record.type} ${record.name} ${record.value}`
  const stateText = { match: 'Matches', missing: 'Missing', mismatch: 'Different value', error: 'Lookup failed' }
  const checks = report.checks.map(check => `<li><strong>${names[check.id]} · ${check.status === 'pass' ? 'Pass' : 'Fail'}</strong>
    <p>${escape(check.nextSteps[0])}</p>
    ${check.records.length ? `<ul>${check.records.map((record, i) => {
      const state = check.evidence.checks?.[i]?.state
      return `<li><code>${escape(recordText(record))}</code>${state ? ` · ${stateText[state]}` : ''}</li>`
    }).join('')}</ul>` : ''}</li>`).join('')
  const fields = report.checks.map(check => `<label>${names[check.id]} records
    <textarea name="${check.id}" rows="2" maxlength="16000" spellcheck="false">${escape(check.records.map(recordText).join('\n'))}</textarea>
    </label>`).join('')
  const status = report.first ? 'The mail provider has accepted the first production invitation.'
    : report.override ? 'An owner override allows the first production invitation.'
    : report.ready ? 'DNS matches the expected records. You can send the first production invitation.'
    : 'The first production invitation is blocked until the checks pass or you record an override.'
  return `<p>Sending domain <strong>${escape(report.domain)}</strong> via ${escape(report.provider)}.</p>
    <p>${status}</p>
    <ul class="mail-checks">${checks}</ul>
    <p class="secondary-link"><a href="/setup/mail">Check DNS again</a></p>
    <h2>Expected DNS records</h2>
    <p>Copy the record type, full DNS name and value from your mail provider. Enter one record per line and leave TXT values unquoted. For DMARC, use the TXT policy you intend to publish at <code>_dmarc.${escape(report.domain)}</code>.</p>
    <form class="mail-readiness-form" method="post" action="/setup/mail">
      <input type="hidden" name="action" value="records">${fields}
      <button type="submit">Save records and check DNS</button>
    </form>
    ${report.override ? `<h2>Recorded override</h2><p>${escape(report.override.reason)} · ${escape(report.override.at)}</p>` : ''}
    ${!report.first && !report.ready && !report.override ? `<h2>Override the first-send check</h2>
      <form class="mail-readiness-form" method="post" action="/setup/mail">
        <input type="hidden" name="action" value="override">
        <label>Reason <textarea name="reason" required maxlength="500" rows="2"></textarea></label>
        <label><input type="checkbox" name="confirm" value="yes" required> Allow production invitations while the DNS checks are failing.</label>
        <button class="secondary" type="submit">Record override</button>
      </form>` : ''}`
}

// This HTTP form works without JavaScript. Authentication is checked at the
// mutation itself, independently of document or client-side route guards.
export async function firstRunResponse(request: Request, bindings: SetupBindings, auth: OperatorAuth, options: { theme?: FrameTheme } = {}): Promise<Response | null> {
  const url = new URL(request.url), path = url.pathname
  const mail = path === '/setup/mail'
  if (!mail && path !== '/setup' && path !== '/app' && !path.startsWith('/app/')) return null
  // Admit the configured origin and Host before returning any owner document.
  if (url.origin !== bindings.AUTH_ORIGIN || (request.headers.has('host') && request.headers.get('host')?.toLowerCase() !== url.host.toLowerCase())) return rejectedResponse(request, failure('invalid_host', 403))
  try {
    const session = await auth.getSession(request)
    if (!mail && path !== '/setup') return session && await needsFirstRun(bindings, session) ? rejectedResponse(request, redirect('/setup')) : null
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) return rejectedResponse(request, new Response(null, { status: 405, headers: { ...securityHeaders(), allow: 'GET, HEAD, POST' } }))
    let mailError: Refusal | undefined
    if (request.method === 'POST') {
      if (request.headers.get('origin') !== bindings.AUTH_ORIGIN || request.headers.get('sec-fetch-site') === 'cross-site') return rejectedResponse(request, failure('invalid_origin', 403))
      if (!session) return rejectedResponse(request, failure('authentication_required', 401))
      if (session.operator.role !== 'owner') return rejectedResponse(request, failure('owner_required', 403))
      if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return rejectedResponse(request, failure('invalid_form', 400))
      if (mail && request.headers.has('authorization')) return rejectedResponse(request, failure('owner_session_required', 403))
      const form = await request.formData()
      if (mail) {
        try {
          await saveMailReadiness(bindings, session.operator.id, form)
          return redirect('/setup/mail')
        } catch (error) {
          if (!(error instanceof Refusal)) throw error
          mailError = error
        }
      } else {
        if (form.get('confirm') !== 'yes') return failure('confirmation_required', 400)
        const name = form.get('displayName')
        if (typeof name === 'string' && auth.changeDisplayName && name.trim() !== session.operator.displayName) {
          try { await auth.changeDisplayName(request, { displayName: name }) }
          catch (error) { const { code, status } = error as { code?: unknown; status?: unknown }; if (typeof code === 'string' && typeof status === 'number' && status < 500) return failure(code, status); throw error }
        }
        await bindings.DB.prepare('INSERT INTO oa_first_run (singleton, completed_by, completed_at) VALUES (1, ?, ?) ON CONFLICT(singleton) DO NOTHING').bind(session.operator.id, Date.now()).run()
        return redirect('/app')
      }
    }
    if (!session) return redirect(mail ? '/signin?returnTo=%2Fsetup%2Fmail' : '/signin?returnTo=%2Fsetup')
    if (mail && session.operator.role !== 'owner') return rejectedResponse(request, failure('owner_required', 403))
    const firstRun = await needsFirstRun(bindings, session)
    if (!mail && !firstRun) return redirect('/app')
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)+localhost)$/.test(url.hostname)
    const frame = await themeFrame(options.theme)
    const title = mail ? 'Mail readiness' : 'Finish setup'
    const readiness = mail ? `${mailError ? `<p role="alert">${escape(mailError.message)}</p>` : ''}
      ${mailReadinessBody(request.method === 'HEAD' ? null : await mailReadiness(bindings), productionMail(bindings))}
      <p class="secondary-link"><a href="${firstRun ? '/setup' : '/app'}">${firstRun ? 'Return to setup' : 'Return to the workspace'}</a></p>` : ''
    const body = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>${fontHead}${frame.head}</head><body><main>${frame.brand}<h1>${title}</h1>${mail ? readiness : `<p>Review the owner of this installation before opening the app.${auth.changeDisplayName ? ' You can correct your name here now, or later in settings.' : ''}</p>${auth.changeDisplayName ? '' : `<dl><dt>Name</dt><dd>${escape(session.operator.displayName)}</dd></dl>`}<dl><dt>Email</dt><dd>${escape(session.operator.email)}</dd></dl>${local ? '<p>This account lives on this computer and needs no email verification.</p>' : ''}${productionMail(bindings) ? '<p class="secondary-link"><a href="/setup/mail">Check mail readiness</a></p>' : ''}<form method="post" action="/setup">${auth.changeDisplayName ? `<label>Your name <input name="displayName" required maxlength="120" autocomplete="name" value="${escape(session.operator.displayName)}"></label>` : ''}<p><label><input type="checkbox" name="confirm" value="yes" required> I confirm this owner account is ready to use.</label></p><button type="submit">Finish setup</button></form>`}</main></body></html>`
    // Native form POSTs need their origin for the unchanged CSRF check above.
    // no-referrer would serialize that navigation's Origin header as null.
    return new Response(request.method === 'HEAD' ? null : body, { status: mailError?.status ?? 200, headers: { ...securityHeaders(), 'content-security-policy': securityHeaders()['content-security-policy'] + '; ' + frame.policy, 'referrer-policy': 'strict-origin', 'content-type': 'text/html; charset=utf-8' } })
  } catch {
    return rejectedResponse(request, failure('setup_unavailable', 503))
  }
}
