import { createMailSender } from './modules/mail/index.mjs'
import { createD1DevelopmentOutbox } from './modules/mail/src/development/index.mjs'
import { devGate, devNotFound } from './modules/operator-auth/index.mjs'
import { escapeHtml, isLoopbackHost, securityHeaders } from './modules/operator-auth/http.mjs'

const mailOff = { async send() { return { status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' } } }

export function usesLocalMailOutbox(env) {
 return env.MAIL_PROVIDER === 'development' && env.AUTH_LOCAL === 'true' &&
  URL.canParse(env.AUTH_ORIGIN) && isLoopbackHost(new URL(env.AUTH_ORIGIN).hostname)
}

export function operatorMail(env) {
 if (env.MAIL_PROVIDER === 'none') return mailOff
 if (usesLocalMailOutbox(env)) {
  const outbox = createD1DevelopmentOutbox({ db: env.DB })
  return { async send(message) {
   await outbox.put(message)
   return { status: 'development', provider: 'development', providerMessageId: null }
  } }
 }
 return env.MAIL_PROVIDER === 'development'
  ? env.RER_DEMO === '1' ? createMailSender({ provider: 'development', mode: 'development' }) : undefined
  : env.MAIL_PROVIDER ? createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}), ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }) : undefined
}

export async function developmentOutboxResponse(request, env) {
 if (!usesLocalMailOutbox(env) || !['GET', 'HEAD'].includes(request.method) || new URL(request.url).origin !== env.AUTH_ORIGIN) return devNotFound()
 const gate = devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: true })
 if (!gate || !await gate.admits(request)) return devNotFound()

 const headers = { ...securityHeaders(), 'content-type': 'text/html; charset=utf-8' }
 if (request.method === 'HEAD') return new Response(null, { headers })
 const messages = await createD1DevelopmentOutbox({ db: env.DB }).list()
 const articles = messages.map(({ message }) => {
  const body = (message.text ?? '').split('\n').map(line => {
   const text = escapeHtml(line)
   const url = URL.canParse(line) ? new URL(line) : null
   return url?.origin === env.AUTH_ORIGIN && !url.username && !url.password
    ? `<a href="${escapeHtml(url.href)}">${text}</a>` : text
  }).join('<br>')
  return `<article><h2>${escapeHtml(message.subject)}</h2><p>To ${escapeHtml(message.to.join(', '))}</p><p>${body}</p></article>`
 }).join('')
 return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Development outbox</title><main><h1>Development outbox</h1>${articles || '<p>No messages yet.</p>'}</main></html>`, { headers })
}
