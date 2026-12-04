import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { withAuditDatabase } from './inkwell/account-audit-db'
import { rejectedResponse } from './base/rejected-response'
import { createDependencies } from './modules/dependencies/index.mjs'
import { createOwnerClaimHandler, createIdpOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { fontDocumentResponse } from './base/font-response'
import { createOperatorAuth, createAuthHandler, createSignInHandler, devGate, devNotFound, type AuthConfig } from './modules/operator-auth/index.mjs'
import { createTwoFactor } from './modules/operator-auth-two-factor/index.mjs'
import { twoFactorResponse } from './modules/operator-auth-two-factor/page.mjs'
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
 RER_DEPLOY_VERSION?: string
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
 WORD_CONVERTER_AUTH?: string
 HUBSPOT_ACCESS_TOKEN?: string
 HUBSPOT_ACCOUNT_ID?: string
 MICROSOFT_GRAPH_ACCESS_TOKEN?: string
 WORD_CONVERTER_URL?: string
 WORD_CONVERTER_TOKEN?: string
 GOOGLE_PUBSUB_EMAIL?: string
 GOOGLE_PUBSUB_SUBSCRIPTION?: string
 GOOGLE_MAILBOX?: string
 GOOGLE_HISTORY_START?: string
 GOOGLE_ACCESS_TOKEN?: string
 BOX_ACCESS_TOKEN?: string
 DROPBOX_ACCESS_TOKEN?: string
 INKWELL_PDF_SEAL_URL?: string
 INKWELL_PDF_SEAL_TOKEN?: string
 CHEST_ORIGIN?: string
 CHEST_SOURCE_FOLDER_ID?: string
 CHEST_SOURCE_ACCESS_TOKEN?: string
 CHEST_FILING_ACCESS_TOKEN?: string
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
const ownerMailProof = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB, config: authConfig(env), mailSender: operatorMail(env), mailProofDeployment: env,
}))
export function operatorAuth(env: Bindings) {
 const config = authConfig(env)
 const native = createOperatorAuth({ db: env.DB, config, mailSender: env.MAIL_PROVIDER === 'none' ? undefined : operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
 const twoFactor = createTwoFactor({ db: env.DB, config })
 return { ...native, getSession: twoFactor.getSession, twoFactor }
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
async function handleAuthResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 const path = url.pathname, appPath = path === '/app' || path.startsWith('/app/')
 const authPath = path.startsWith('/auth/'), dependencyPath = path.startsWith('/.well-known/rer-') || path.startsWith('/auth/dependencies/')
 // The key exchange answers only a local runtime holding RER_DEV_KEY.
 if (path === '/__dev/key') {
  const gate = env.MAIL_PROVIDER === 'development' ? devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' }) : null
  if (!gate) return devNotFound()
  return await gate.exchange(request) ?? devNotFound()
 }
 if (!appPath && !authPath && !dependencyPath && path !== '/setup' && path !== '/setup/mail' && path !== '/signin') return null
 const auth = operatorAuth(env)
 if (authPath) {
  const factor = await twoFactorResponse(auth, request)
  if (factor) return fontDocumentResponse(factor)
 }
 const nativeRequest = (authPath || dependencyPath) && path !== '/auth/signout' ? await auth.twoFactor.protect(request) : request
 if (dependencyPath) {
  const linked = await createDependencies({ db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth, claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(nativeRequest)
  if (linked) return linked
 }
 // Base's signed claim is configured by the per-visitor demo host.
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) {
  return createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL.toLowerCase(), publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })(request)
 }
 if (url.pathname === '/auth/owner-claim') return createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:req=>req.headers.get('CF-Connecting-IP')??''})(request)
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(auth, {
   defaultReturnTo: '/setup',
  })(request)
  if (page) return fontDocumentResponse(page)
 }
 if (authPath) return fontDocumentResponse(await createAuthHandler(auth)(nativeRequest))
 if (path === '/setup' || url.pathname === '/setup/mail' || appPath) {
  if (['GET', 'HEAD'].includes(request.method) && (await auth.twoFactor.info(request))?.pending) {
   const query = new URLSearchParams({ returnTo: url.pathname + url.search })
   return new Response(null, { status: 303, headers: { ...privateHeaders, location: '/auth/two-factor?' + query } })
  }
  const setup = await firstRunResponse(request, env, auth, { theme })
  if (setup) return setup
 }
 if (appPath && !await auth.getSession(request)) return new Response(null, { status: 303, headers: { ...privateHeaders, location: '/signin' } })

 return null
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const native = runtimeBindings(original)
 const proof = await ownerMailProof(request, native)
 if (proof) return proof
 const path = new URL(request.url).pathname
 let scoped = native
 if (path.startsWith('/auth/') || path.startsWith('/.well-known/rer-') || ['/signin','/setup','/setup/mail','/app'].includes(path) || path.startsWith('/app/')) {
  const session = await operatorAuth(native).getSession(request)
  const established = session || await native.DB.prepare('SELECT 1 AS present FROM oa_operators LIMIT 1').first()
  if (established) scoped = { ...native, DB: withAuditDatabase(native.DB, session?.operator.id ?? {kind:'system',id:'authentication'}) }
 }
 const response = await handleAuthResponse(request, scoped)
 return response ? rejectedResponse(request, response) : null
}
