import type { CommandContext } from './envelopes'
import { id, insist, now, text, type Env } from './model'
import { atomic, commandWrite, roleGuard } from './storage'
import { brandColor, brandDomain, brandLogoUrl, brandMailbox, brandSenderName } from './brand-record.mjs'

export interface SigningBrandAppearance {
  name: string
  logoUrl: string
  primaryColor: string
  secondaryColor: string
}

export interface SigningBrand extends SigningBrandAppearance {
  id: string
  version: number
  senderName: string
  replyTo: string
  sendingDomain: string
  footer: string
}

function color(value: unknown, label: string) {
  const hex = text(value, label, 7)
  insist(brandColor(hex), 'Use six-digit hex colors.')
  return hex.toLowerCase()
}

function logo(value: unknown) {
  const url = brandLogoUrl(text(value, 'a public HTTPS logo URL', 1024))
  insist(url, 'Enter a public HTTPS logo URL without credentials, query parameters or a fragment.')
  return url
}

export function brandedFrom(defaultFrom: string, brand: SigningBrand) {
  const address = (defaultFrom.match(/<([^<>]+)>\s*$/)?.[1] ?? defaultFrom).trim()
  const from = `${address.split('@')[0]}@${brand.sendingDomain}`
  insist(brandMailbox(address) && brandMailbox(from), 'Configure a valid sending mailbox for branded invitations.', 409)
  return `${brand.senderName} <${from}>`
}

export function brandAppearance({ name, logoUrl, primaryColor, secondaryColor }: SigningBrand): SigningBrandAppearance {
  return { name, logoUrl, primaryColor, secondaryColor }
}

export async function listSigningBrands(env: Env) {
  const { results } = await env.DB.prepare("SELECT data FROM iw_signing_brands ORDER BY json_extract(data,'$.name') COLLATE NOCASE,id").all<{ data: string }>()
  return results.map(row => JSON.parse(row.data) as SigningBrand)
}

export async function loadSigningBrand(env: Env, brandId: string) {
  const row = await env.DB.prepare('SELECT data FROM iw_signing_brands WHERE id=?').bind(brandId).first<{ data: string }>()
  insist(row, 'Signing brand not found.', 404)
  return {
    brand: JSON.parse(row.data) as SigningBrand,
    guard: { sql: 'EXISTS(SELECT 1 FROM iw_signing_brands WHERE id=? AND data=?)', values: [brandId, row.data] },
  }
}

// Keep URLs, mailbox addresses and free-form footer text out of the account audit.
const auditBrand = ({ name, senderName, primaryColor, secondaryColor, sendingDomain, version }: SigningBrand) =>
  JSON.stringify({ name, senderName, primaryColor, secondaryColor, sendingDomain, version })

export async function saveSigningBrand(env: Env, context: CommandContext, input: Record<string, unknown>) {
  insist(context.actor.role === 'owner' || context.actor.role === 'admin', 'Only an owner or admin can manage signing brands.', 403)
  const existing = input.id === undefined ? undefined : await loadSigningBrand(env, text(input.id, 'a brand ID', 100))
  const before = existing?.brand
  insist(!before || input.version === before.version, 'This brand changed. Refresh and try again.', 409)
  const senderName = text(input.senderName, 'a sender name', 120)
  insist(brandSenderName(senderName), 'Use a single-line sender name without email address delimiters.')
  const replyTo = text(input.replyTo, 'a reply-to address', 254)
  insist(brandMailbox(replyTo), 'Enter one valid reply-to email address.')
  const sendingDomain = text(input.sendingDomain, 'a sending domain', 189).toLowerCase()
  insist(brandDomain(sendingDomain), 'Enter a sending domain such as mail.example.com.')
  const brand: SigningBrand = {
    id: before?.id ?? id(), version: (before?.version ?? 0) + 1,
    name: text(input.name, 'a brand name', 120), senderName, replyTo, sendingDomain,
    logoUrl: logo(input.logoUrl),
    primaryColor: color(input.primaryColor, 'a primary color'),
    secondaryColor: color(input.secondaryColor, 'a secondary color'),
    footer: text(input.footer, 'an email footer', 2000),
  }
  const result = { id: brand.id, version: brand.version }
  await atomic(env.DB, [roleGuard(context.actor, ['owner', 'admin']), ...(existing ? [existing.guard] : [])], [
    env.DB.prepare('INSERT INTO iw_signing_brands(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').bind(brand.id, JSON.stringify(brand)),
    env.DB.prepare('INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json) VALUES(?,?,?,?,?,?,?)')
      .bind(id().replaceAll('-', ''), now(), context.actor.id, before ? 'signing_brand.changed' : 'signing_brand.created', `signing-brand:${brand.id}`, before ? auditBrand(before) : null, auditBrand(brand)),
    commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result),
  ])
  return result
}
