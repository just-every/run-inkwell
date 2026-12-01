// Transaction guards adapted from locket/src/locket/execution.ts: approval and
// current-version facts are rechecked in the same atomic D1 batch as writes.
import { insist, Refusal, id, type Actor, type Env, type Envelope } from './model'
import { noticeWrites } from './notices'
import { admittedFactorSql } from '../modules/operator-auth-two-factor/store.mjs'
import { agreementEventWrite } from './door/agreement-events'
import { oauthAccessGuard } from './oauth-authority'
export interface Guard { sql: string; values: unknown[] }
/** A Base member's Inkwell role (ACCESS-001): sender or viewer, viewer when none was chosen. */
export const memberRoleSql = (operator: string) => `COALESCE((SELECT role FROM iw_member_roles WHERE operator_id=${operator}),'viewer')`
/** The actor still holds one of `roles` (Inkwell roles), at the same account version, in the same atomic batch. */
export function roleGuard(actor: Actor, roles = ['owner', 'admin', 'sender']): Guard {
 const base = roles.filter(r => r === 'owner' || r === 'admin'), member = roles.filter(r => r === 'sender' || r === 'viewer')
 const sql = `EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=? AND o.version=? AND o.status='active' AND (o.role IN (${base.map(() => '?').join(',') || "''"})${member.length ? ` OR (o.role='member' AND ${memberRoleSql('o.id')} IN (${member.map(() => '?').join(',')}))` : ''}))`
 const values: unknown[] = [actor.id, actor.version, ...base, ...member]
 if (actor.apiKeyId) return { sql: sql + " AND EXISTS(SELECT 1 FROM iw_api_keys k WHERE k.id=? AND k.member_id=? AND k.member_version=? AND k.member_role=? AND k.revoked_at IS NULL AND k.suspended_at IS NULL AND k.expires_at>max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value=?))", values: [...values, actor.apiKeyId, actor.id, actor.version, actor.role, new Date().toISOString(), actor.apiScope] }
 if (actor.oauth) { const grant = oauthAccessGuard(actor, actor.oauth); return { sql: sql + ' AND ' + grant.sql, values: [...values, ...grant.values] } }
 if (actor.agentId) return { sql: sql + ' AND EXISTS(SELECT 1 FROM iw_agents WHERE id=? AND owner_id=? AND owner_version=? AND revoked_at IS NULL)', values: [...values, actor.agentId, actor.id, actor.version] }
 if (actor.sessionId) return { sql: sql + ` AND EXISTS(SELECT 1 FROM oa_sessions s WHERE s.id=? AND s.operator_id=? AND s.operator_version=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.second_factor IS ? AND ${admittedFactorSql('s')})`, values: [...values, actor.sessionId, actor.id, actor.version, Date.now(), actor.sessionSecondFactor ?? null] }
 return { sql, values }
}
export function guardStatements(db: D1Database, guards: Guard[]) { const key = id(); return { check: db.prepare(`INSERT INTO iw_guards(id,ok) VALUES(?,CASE WHEN ${guards.map(g => `(${g.sql})`).join(' AND ') || '1'} THEN 1 ELSE 0 END)`).bind(key, ...guards.flatMap(g => g.values)), clear: db.prepare('DELETE FROM iw_guards WHERE id=?').bind(key) } }
export async function atomic(db: D1Database, guards: Guard[], writes: D1PreparedStatement[]) { const g = guardStatements(db, guards); try { await db.batch([g.check, ...writes, g.clear]) } catch (error) { if (String(error).includes('CHECK constraint') || String(error).includes('UNIQUE constraint')) throw new Refusal('This record changed or this request was already used. Refresh and try again.', 409); throw error } }
export async function getEnvelope(db: D1Database, envelopeId: string): Promise<Envelope> { const row = await db.prepare('SELECT data FROM iw_envelopes WHERE id=?').bind(envelopeId).first<{data:string}>(); insist(row, 'Envelope not found.', 404); return JSON.parse(row.data) }
function eventWrites(db: D1Database, envelope: Envelope, start = 0) { return envelope.events.slice(start).map((event, i) => db.prepare('INSERT INTO iw_events(envelope_id,sequence,hash,data) VALUES(?,?,?,?)').bind(envelope.id, start + i, event.hash, JSON.stringify(event))) }
export function envelopeInsertWrites(db: D1Database, envelope: Envelope, actor: Actor) {
 return [
  db.prepare('INSERT INTO iw_envelopes(id,version,data) VALUES(?,?,?)').bind(envelope.id, envelope.version, JSON.stringify(envelope)),
  ...eventWrites(db, envelope), agreementEventWrite(db, null, envelope, actor),
 ]
}
export async function insertEnvelope(db: D1Database, envelope: Envelope, actor: Actor, extra: D1PreparedStatement[] = [], guards: Guard[] = []) {
 await atomic(db, [roleGuard(actor), ...guards], [...envelopeInsertWrites(db, envelope, actor), ...extra])
}
/** ADMIN-001: a sender still created the envelope or still holds an edit share of it, in the same atomic batch. */
const senderGuard = (actor: Actor, envelopeId: string): Guard => ({ sql: "EXISTS(SELECT 1 FROM iw_envelopes WHERE id=? AND (json_extract(data,'$.createdBy')=? OR EXISTS(SELECT 1 FROM iw_effective_shares WHERE envelope_id=? AND operator_id=? AND access='edit')))", values: [envelopeId, actor.id, envelopeId, actor.id] })
/** DELIV-008: the sender notices for the events this change adds are written in the same batch, after `extra`. */
export async function commitEnvelope(env: Env, before: Envelope, after: Envelope, actor: Actor | null, extra: D1PreparedStatement[] = [], guards: Guard[] = []) {
 const db = env.DB
 after.version = before.version + 1
 const notices = await noticeWrites(env, before, after)
 await atomic(db, [
  { sql: 'EXISTS(SELECT 1 FROM iw_envelopes WHERE id=? AND version=?)', values: [before.id, before.version] },
  ...(actor ? [roleGuard(actor)] : []), ...(actor?.role === 'sender' ? [senderGuard(actor, before.id)] : []), ...guards,
 ], [
  db.prepare('UPDATE iw_envelopes SET version=?,data=? WHERE id=?').bind(after.version, JSON.stringify(after), after.id),
  ...eventWrites(db, after, before.events.length), agreementEventWrite(db, before, after, actor), ...extra, ...notices,
 ])
}
export function commandWrite(db: D1Database, actor: string, commandId: string, fingerprint: string, result: unknown) { return db.prepare('INSERT INTO iw_commands(actor,command_id,fingerprint,result,created_at) VALUES(?,?,?,?,?)').bind(actor,commandId,fingerprint,JSON.stringify(result),Date.now()) }
export async function previousCommand(db: D1Database, actor: string, commandId: string, fingerprint: string) { if(actor.startsWith('api-key:')||actor.startsWith('oauth-grant:'))await db.prepare('DELETE FROM iw_commands WHERE actor=? AND command_id=? AND created_at<=?').bind(actor,commandId,Date.now()-24*60*60_000).run(); const row = await db.prepare('SELECT fingerprint,result FROM iw_commands WHERE actor=? AND command_id=?').bind(actor,commandId).first<{fingerprint:string;result:string}>(); if (!row) return undefined; insist(row.fingerprint === fingerprint, 'This command ID was already used for different input.',409); return JSON.parse(row.result) }
