import { createMailSender } from './modules/mail/index.mjs'
import { createD1DevelopmentOutbox } from './modules/mail/src/development/index.mjs'
import { devGate, devNotFound } from './modules/operator-auth/index.mjs'
import { AuthError } from './modules/operator-auth/errors.mjs'
import { escapeHtml, requireOrigin, securityHeaders } from './modules/operator-auth/http.mjs'

const mailOff = { async send() { return { status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' } } }

function localMailOutboxGate(env) {
 if (env.MAIL_PROVIDER !== 'development') return null
 return devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' })
}

export const usesLocalMailOutbox = env => localMailOutboxGate(env) !== null

export function operatorMail(env) {
 if (env.MAIL_PROVIDER === 'none') return mailOff
 if (usesLocalMailOutbox(env)) {
  const outbox = createD1DevelopmentOutbox({ db: env.DB })
  return { async send(message) {
   await outbox.put(message)
   return { status: 'development', provider: 'development', providerMessageId: null }
  } }
 }
 if (env.MAIL_PROVIDER === 'development') {
  return env.AUTH_LOCAL === 'true' || env.RER_DEMO === '1' ? createMailSender({ provider: 'development', mode: 'development' }) : undefined
 }
 if (!env.MAIL_PROVIDER) return undefined
 return createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}), ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) })
}

export async function developmentOutboxResponse(request, env) {
 const gate = localMailOutboxGate(env)
 if (!gate || !['GET', 'HEAD'].includes(request.method)) return devNotFound()
 try {
  requireOrigin(request, { origin: env.AUTH_ORIGIN, local: true })
 } catch (error) {
  if (!(error instanceof AuthError)) throw error
  return devNotFound()
 }
 if (!await gate.admits(request)) return devNotFound()

 const headers = { ...securityHeaders(), 'content-type': 'text/html; charset=utf-8' }
 if (request.method === 'HEAD') return new Response(null, { headers })
 const messages = await createD1DevelopmentOutbox({ db: env.DB }).list()
 const articles = messages.map(({ message }) => {
  const body = (message.text ?? '').split('\n').map(line => {
   const text = escapeHtml(line)
   return line.startsWith(env.AUTH_ORIGIN + '/') ? `<a href="${text}">${text}</a>` : text
  }).join('<br>')
  return `<article><h2>${escapeHtml(message.subject)}</h2><p>To ${escapeHtml(message.to.join(', '))}</p><p>${body}</p></article>`
 }).join('')
 return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Development outbox</title><main><h1>Development outbox</h1>${articles || '<p>No messages yet.</p>'}</main></html>`, { headers })
}
