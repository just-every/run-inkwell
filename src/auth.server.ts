import { withAuditDatabase } from './inkwell/account-audit-db'
import { rejectedResponse } from './base/rejected-response'
import { createDependencies } from './modules/dependencies/index.mjs'
import { createOwnerClaimHandler, createIdpOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { admitted } from './base/setup-state'
import { signingPortal } from './inkwell/first-run'
import { fontDocumentResponse } from './base/font-response'
import { createOperatorAuth, createAuthHandler, createSignInHandler, devGate, devNotFound, type AuthConfig } from './modules/operator-auth/index.mjs'
import { operatorMail } from './mail.server.mjs'
import branding from './branding.json'

// What the Base frames (sign-in and /setup) link as their theme:
// public/frame.css imports the declared rer-theme.css, then lays the frames
// out in the setup look on Inkwell's tokens, which the font head links
// (public/fonts/fonts.css).
const theme = { href: '/frame.css', productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 RER_BUSINESS_TRUST?: string
 STRIPE_PAYMENTS_SECRET_KEY?: string
 STRIPE_PAYMENTS_TEST_MODE?: string
 STRIPE_PAYMENTS_BUYER_NAME?: string
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 RER_DEMO?: string
 DB: D1Database
 /** Built browser files; hosted deploys run the Worker first (staticAssetResponse). */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_VERSION?: { id: string }
 IDENTITY_PROVIDER?: string
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_MODELS_SERVICE?: string
 RER_MODELS_KEY?: string
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 INSTALLATION_KEY?: string
 INSTALLATION_KEY_PREVIOUS?: string
 SESSION_SECRET: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'rer' | 'resend' | 'sendgrid' | 'cloudflare'
 MAIL_RELAY_URL?: string
 MAIL_FROM?: string
 MAIL_API_KEY?: string
 HUBSPOT_ACCESS_TOKEN?: string
 HUBSPOT_ACCOUNT_ID?: string
 MICROSOFT_GRAPH_ACCESS_TOKEN?: string
 GOOGLE_PUBSUB_EMAIL?: string
 GOOGLE_PUBSUB_SUBSCRIPTION?: string
 GOOGLE_MAILBOX?: string
 GOOGLE_HISTORY_START?: string
 GOOGLE_ACCESS_TOKEN?: string
 BOX_ACCESS_TOKEN?: string
 DROPBOX_ACCESS_TOKEN?: string
 TWILIO_ACCOUNT_SID?: string
 TWILIO_AUTH_TOKEN?: string
 TWILIO_FROM?: string
 TURNSTILE_SITE_KEY?: string
 TURNSTILE_SECRET_KEY?: string
 MAIL_ACCOUNT_ID?: string
 /** DELIV-001: the provider's webhook signing key (Resend whsec_…, SendGrid's public key); optional. */
 MAIL_INBOUND_DOMAIN?: string
 MAIL_INBOUND_SECRET?: string
 MAIL_INBOUND_API_KEY?: string
 MAIL_WEBHOOK_KEY?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export const authConfig = (env: Bindings): AuthConfig => ({ dependencies: true, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_FROM, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
export function operatorAuth(env: Bindings) {
 return createOperatorAuth({ db: env.DB, config: authConfig(env), mailSender: env.MAIL_PROVIDER === 'none' ? undefined : operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
async function handleAuthResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const linked = await createDependencies({ db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth: operatorAuth(env), claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(request)
  if (linked) return linked
 }
 // Base's signed claim is configured by the per-visitor demo host.
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) {
  return createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL.toLowerCase(), publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })(request)
 }
 if (url.pathname === '/auth/owner-claim') return createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:req=>req.headers.get('CF-Connecting-IP')??''})(request)
 // The key exchange answers only a local runtime holding RER_DEV_KEY.
 if (url.pathname === '/__dev/key') {
  const gate = env.MAIL_PROVIDER === 'development' ? devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' }) : null
  if (!gate) return devNotFound()
  return await gate.exchange(request) ?? devNotFound()
 }
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/setup',
  })(request)
  if (page) return fontDocumentResponse(page)
 }
 if (url.pathname.startsWith('/auth/')) return fontDocumentResponse(await createAuthHandler(operatorAuth(env))(request))
 const app = url.pathname === '/app' || url.pathname.startsWith('/app/')
 if (url.pathname === '/setup' || app) {
  const auth = operatorAuth(env)
  const session = await auth.getSession(request)
  // Agent setup already configured the installation. Native sign-in still
  // controls workspace access. The manual owner review remains for other installs.
  if (session && admitted(request, env.AUTH_ORIGIN) && (app || ['GET', 'HEAD'].includes(request.method)) && await signingPortal(env.DB)) {
   return app ? null : new Response(null, { status: 303, headers: { ...privateHeaders, location: '/app' } })
  }
  const setup = await firstRunResponse(request, env, auth, { theme })
  if (setup) return setup
  if (app && !session) return new Response(null, { status: 303, headers: { ...privateHeaders, location: '/signin' } })
 }

 return null
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const native = runtimeBindings(original), path = new URL(request.url).pathname
 let scoped = native
 if (path.startsWith('/auth/') || path.startsWith('/.well-known/rer-') || ['/signin','/setup','/app'].includes(path) || path.startsWith('/app/')) {
  const session = await operatorAuth(native).getSession(request)
  const established = session || await native.DB.prepare('SELECT 1 AS present FROM oa_operators LIMIT 1').first()
  if (established) scoped = { ...native, DB: withAuditDatabase(native.DB, session?.operator.id ?? {kind:'system',id:'authentication'}) }
 }
 const response = await handleAuthResponse(request, scoped)
 return response ? rejectedResponse(request, response) : null
}
