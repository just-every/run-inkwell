import { validatePdfText } from './pdf'
import { insist, now, type Env } from './model'
import { atomic, commandWrite, roleGuard } from './storage'
import { chooseReminders, type Reminders } from './reminders'
import { defaultExpiryDays, maxExpiryDays } from './expiry'
import { accountTimeZone, isUsTimeZone, type UsTimeZone } from './zone'
import type { CommandContext } from './envelopes'

export interface EnvelopeDefaults { disclosureText?: string; adoptionMethods?: import('./model').AdoptionMethod[]; authentication?: 'email' | 'link'; allowReassignment?: boolean; hideDocumentsWithoutFields?: boolean; expiryDays: number; reminders: Reminders | null; timeZone: UsTimeZone; version: number; actor: string | null; at: string | null }
type StoredEnvelopeDefaults = Omit<EnvelopeDefaults, 'timeZone'> & { timeZone?: UsTimeZone }
const key = 'envelope_defaults'
/** ADMIN-004: defaults for new envelopes and templates, plus the workspace's live reminder and follow-up time zone. */
export async function envelopeDefaults(env: Env): Promise<EnvelopeDefaults> {
  const row = await env.DB.prepare('SELECT value FROM iw_settings WHERE key=?').bind(key).first<{ value: string }>()
  const stored: StoredEnvelopeDefaults = row ? JSON.parse(row.value) : { expiryDays: defaultExpiryDays, reminders: null, version: 0, actor: null, at: null }
  return { ...stored, timeZone: isUsTimeZone(stored.timeZone) ? stored.timeZone : accountTimeZone }
}
export const workspaceTimeZone = async (env: Env) => (await envelopeDefaults(env)).timeZone
export async function envelopeDefaultHistory(env: Env) {
  const rows = (await env.DB.prepare('SELECT version,actor,at,before_value,after_value FROM iw_envelope_default_versions ORDER BY version').all<{version:number;actor:string;at:string;before_value:string;after_value:string}>()).results
  return rows.map(({before_value,after_value,...row}) => ({...row,before:JSON.parse(before_value) as StoredEnvelopeDefaults,after:JSON.parse(after_value) as StoredEnvelopeDefaults}))
}
export async function setEnvelopeDefaults(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const actor = context.actor
  insist((actor.role === 'owner' || actor.role === 'admin') && Boolean(actor.sessionId) && !actor.agentId, 'Only a signed-in owner or admin can change envelope defaults.', 403)
  insist(Number.isSafeInteger(input.expectedVersion) && (input.expectedVersion as number) >= 0, 'Give the current envelope defaults version.')
  insist(Number.isInteger(input.expiryDays) && (input.expiryDays as number) >= 1 && (input.expiryDays as number) <= maxExpiryDays, `Set the default expiry from 1 to ${maxExpiryDays} whole days.`)
  insist(input.reminders !== undefined, 'Give reminder settings, or null to turn automatic reminders off.')
  const before = await envelopeDefaults(env)
  insist(input.expectedVersion === before.version, 'Envelope defaults changed. Refresh and try again.', 409)
  const timeZone = input.timeZone === undefined ? before.timeZone : input.timeZone
  insist(isUsTimeZone(timeZone), 'Choose a supported US workspace time zone.')
  insist(input.hideDocumentsWithoutFields===undefined||typeof input.hideDocumentsWithoutFields==='boolean','Choose whether documents without fields are hidden.')
  insist(input.allowReassignment === undefined || typeof input.allowReassignment === 'boolean', 'Choose whether recipients may reassign their signing.')
  insist(input.authentication === undefined || input.authentication === 'email' || input.authentication === 'link', 'Choose email code or link only as the default authentication.')
  insist(input.adoptionMethods === undefined || Array.isArray(input.adoptionMethods) && input.adoptionMethods.length > 0 && input.adoptionMethods.every(method => ['typed','drawn','uploaded'].includes(String(method))), 'Allow at least one signature adoption method: typed, drawn or uploaded.')
  insist(input.disclosureText === undefined || typeof input.disclosureText === 'string' && input.disclosureText.length <= 4000, 'Give at most 4,000 characters of additional consumer disclosure.')
  const disclosureText = input.disclosureText === undefined ? before.disclosureText ?? '' : (input.disclosureText as string).trim()
  await validatePdfText([disclosureText])
  const defaults: EnvelopeDefaults = { disclosureText, adoptionMethods: input.adoptionMethods === undefined ? before.adoptionMethods ?? ['typed','drawn','uploaded'] : [...new Set(input.adoptionMethods as import('./model').AdoptionMethod[])].sort(), authentication: input.authentication as EnvelopeDefaults['authentication'] ?? before.authentication ?? 'email', allowReassignment: input.allowReassignment as boolean ?? before.allowReassignment ?? false, hideDocumentsWithoutFields: input.hideDocumentsWithoutFields as boolean ?? before.hideDocumentsWithoutFields ?? false, expiryDays: input.expiryDays as number, reminders: chooseReminders(input.reminders) ?? null, timeZone, version: before.version + 1, actor: actor.id, at: now() }, result = { defaults }
  await atomic(env.DB, [roleGuard(actor, ['owner', 'admin']), { sql: "COALESCE((SELECT json_extract(value,'$.version') FROM iw_settings WHERE key=?),0)=?", values: [key, before.version] }], [
    env.DB.prepare('INSERT INTO iw_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(key, JSON.stringify(defaults), defaults.at, actor.id),
    env.DB.prepare('INSERT INTO iw_envelope_default_versions(version,actor,at,before_value,after_value) VALUES(?,?,?,?,?)').bind(defaults.version,actor.id,defaults.at,JSON.stringify(before),JSON.stringify(defaults)),
    commandWrite(env.DB, actor.id, context.commandId, context.fingerprint, result),
  ])
  return result
}
