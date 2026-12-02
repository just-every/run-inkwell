import { auditEvent, insist, now, text, type Env, type Envelope, type Actor } from './model'
import { atomic, commandWrite, memberRoleSql, roleGuard, type Guard } from './storage'
import type { CommandContext } from './envelopes'
import { templateTransferWrites } from './templates'
import { agreementChangeEvent } from './door/agreement-events'

/** ACCESS-001 / ADMIN-001: Inkwell's roles over Base's accounts. Base's owner and admin keep their names; a Base member
 * is Inkwell's sender or viewer (viewer unless an owner or admin chose sender). Owners and admins act on and see every
 * envelope; a sender acts on and sees the envelopes they created and those shared with them (ADMIN-001); a viewer reads
 * every envelope and changes none. Signing one's own turn (MANAGE-003) is open to every role. */
export const memberRoles = ['sender', 'viewer'] as const
export type MemberRole = typeof memberRoles[number]

import { namedApprover } from './internal-approval'
export type Access = 'none' | 'view' | 'edit'
/** ADMIN-001: what `actor` may do with `envelope`. Owners and admins edit every envelope; a sender edits their own and
 * those shared with them to edit, and reads those shared to view; a viewer reads every envelope, and an edit share
 * never lets a viewer change one (the role caps the share; it applies if they become a sender). `share` is the actor's
 * share of this envelope, if any. */
export function accessFrom(actor: Actor, envelope: Envelope, share?: string | null): Access {
  if (actor.role === 'owner' || actor.role === 'admin' || (actor.role === 'sender' && envelope.createdBy === actor.id)) return 'edit'
  if (actor.role === 'viewer') return 'view'
  // ROUTE-004: a named internal approver reads the envelope from the request onward.
  return share === 'edit' ? 'edit' : share === 'view' || namedApprover(envelope, actor.id) ? 'view' : 'none'
}
export async function envelopeAccess(env: Env, actor: Actor, envelope: Envelope) {
  return accessFrom(actor, envelope, (await env.DB.prepare('SELECT access FROM iw_effective_shares WHERE envelope_id=? AND operator_id=?').bind(envelope.id, actor.id).first<{ access: string }>())?.access)
}
export async function insistAccess(env: Env, actor: Actor, envelope: Envelope, needed: 'view' | 'edit') {
  const access = await envelopeAccess(env, actor, envelope)
  insist(access === 'edit' || (needed === 'view' && access === 'view'), needed === 'view' ? 'You can open only envelopes you sent or that were shared with you.' : 'You can change only envelopes you sent or that were shared with you to edit.', 403)
  return access
}
/** Who may share an envelope or take a share back: its sender, an owner or an admin; never someone it is shared with. */
export const mayShare = (actor: Actor, envelope: Envelope) => actor.role === 'owner' || actor.role === 'admin' || (actor.role === 'sender' && envelope.createdBy === actor.id)

/** Every active person in the workspace with their Inkwell role, for owners and admins. */
export async function listPeople(env: Env) {
  return (await env.DB.prepare(`SELECT o.id, o.display_name AS name, o.email, CASE WHEN o.role='member' THEN ${memberRoleSql('o.id')} ELSE o.role END AS role FROM oa_operators o WHERE o.status='active' ORDER BY o.created_at, o.id`).all<{ id: string; name: string; email: string; role: string }>()).results
}

const departedSender = () => `o.status='inactive' AND o.role='member' AND ${memberRoleSql('o.id')}='sender'`
const envelopeOwner = "json_extract(e.data,'$.createdBy')"

/** Inactive senders with records to transfer, visible only in the administrative workspace. */
export async function listDepartingSenders(env: Env) {
  return (await env.DB.prepare(`
    SELECT o.id, o.display_name AS name, o.email FROM oa_operators o
    WHERE ${departedSender()} AND (
      EXISTS(SELECT 1 FROM iw_envelopes e WHERE ${envelopeOwner}=o.id)
      OR EXISTS(SELECT 1 FROM iw_templates t WHERE t.created_by=o.id)
    ) ORDER BY o.display_name, o.id`).all<{ id: string; name: string; email: string }>()).results
}

/** ADMIN-002: reassign record custody and append evidence in one batch. Signer sessions and delivery records
 * refer to the envelope ID, so a transfer leaves their links and progress intact. */
export async function transferMemberWork(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const { actor, commandId, fingerprint } = context
  insist(actor.role === 'owner' || actor.role === 'admin', 'Only an owner or admin can transfer work.', 403)
  const from = text(input.from, 'a departing sender', 100), to = text(input.to, 'a new owner', 100)
  const db = env.DB
  const source = `SELECT 1 FROM oa_operators o WHERE o.id=? AND ${departedSender()}`
  const destination = `SELECT 1 FROM oa_operators o WHERE o.id=? AND o.status='active'
    AND (o.role IN ('owner','admin') OR (o.role='member' AND ${memberRoleSql('o.id')}='sender'))`
  insist(await db.prepare(source).bind(from).first(), 'Choose a deactivated sender in this workspace.', 409)
  insist(await db.prepare(destination).bind(to).first(), 'Choose an active sender, admin or owner in this workspace.', 409)

  const { results: envelopes } = await db.prepare(`
    SELECT e.id, e.version, json_extract(e.data,'$.status') AS status,
      COALESCE(json_extract(e.data,'$.events[#-1].hash'),'') AS head
    FROM iw_envelopes e WHERE ${envelopeOwner}=? ORDER BY e.id`).bind(from)
    .all<{ id: string; version: number; status: Envelope['status']; head: string }>()
  const at = now(), before = { ownerId: from }, after = { ownerId: to }
  const templates = await templateTransferWrites(env, from, to, actor.id, at)
  insist(envelopes.length || templates.count, 'This sender has no work to transfer.', 409)

  const guards: Guard[] = [
    roleGuard(actor, ['owner', 'admin']),
    { sql: `EXISTS(${source}) AND EXISTS(${destination})`, values: [from, to] },
    { sql: `(SELECT count(*) FROM iw_envelopes e WHERE ${envelopeOwner}=?)=?`, values: [from, envelopes.length] },
    templates.guard,
  ]
  const writes = [...templates.writes]
  // Each record's hash uses its live chain head. Compare the snapshot in the same transaction
  // so a recipient signing concurrently cannot have their progress overwritten.
  for (let start = 0; start < envelopes.length; start += 200) {
    const changes = JSON.stringify(await Promise.all(envelopes.slice(start, start + 200).map(async envelope => {
      const event = await auditEvent(envelope.head, 'envelope.ownership_transferred', actor.id, { before, after }, at)
      const agreement = agreementChangeEvent(envelope, { ...envelope, version: envelope.version + 1 }, actor, event)
      return { id: envelope.id, version: envelope.version, event, agreement }
    })))
    const match = "e.id=json_extract(change.value,'$.id')"
    guards.push({
      sql: `NOT EXISTS(SELECT 1 FROM json_each(?) change LEFT JOIN iw_envelopes e ON ${match}
        WHERE e.version IS NOT json_extract(change.value,'$.version') OR ${envelopeOwner} IS NOT ?)`,
      values: [changes, from],
    })
    writes.push(
      db.prepare(`INSERT INTO iw_events(envelope_id,sequence,hash,data)
        SELECT e.id,json_array_length(e.data,'$.events'),json_extract(change.value,'$.event.hash'),json_extract(change.value,'$.event')
        FROM iw_envelopes e JOIN json_each(?) change ON ${match}`).bind(changes),
      db.prepare(`UPDATE iw_envelopes AS e SET version=e.version+1,
        data=json_set(e.data,'$.createdBy',?,'$.version',e.version+1,'$.events[#]',json_extract(change.value,'$.event'))
        FROM json_each(?) change WHERE ${match}`).bind(to, changes),
      db.prepare(`INSERT INTO agent_door_events(id,uri,event)
        SELECT json_extract(value,'$.agreement.id'),json_extract(value,'$.agreement.uri'),json_extract(value,'$.agreement')
        FROM json_each(?) ORDER BY CAST(key AS INTEGER)`).bind(changes),
    )
  }
  const result = { envelopes: envelopes.length, templates: templates.count }
  writes.push(db.prepare(`INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
    VALUES(lower(hex(randomblob(16))),?,?,'member.work_transferred',?,?,?)`)
    .bind(at, actor.id, 'member:' + from, JSON.stringify(before), JSON.stringify({ ...after, ...result })))
  await atomic(db, guards, [...writes, commandWrite(db, actor.id, commandId, fingerprint, result)])
  return result
}

export async function setMemberRole(env: Env, context: CommandContext, input: Record<string, unknown>) {
  insist(context.actor.role === 'owner' || context.actor.role === 'admin', 'Only an owner or admin can change roles.', 403)
  const operatorId = text(input.operatorId, 'a person', 100), role = input.role as MemberRole
  insist(memberRoles.includes(role), 'Choose sender or viewer.')
  const target = await env.DB.prepare("SELECT role FROM oa_operators WHERE id=? AND status='active'").bind(operatorId).first<{ role: string }>()
  insist(target, 'That person is not active in this workspace.', 404)
  insist(target.role === 'member', 'Owners and admins already act on every envelope; change their role in Base.', 409)
  const result = { operatorId, role }
  await atomic(env.DB, [roleGuard(context.actor, ['owner', 'admin']), { sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND status='active' AND role='member')", values: [operatorId] }], [
    env.DB.prepare('INSERT INTO iw_member_roles(operator_id,role,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(operator_id) DO UPDATE SET role=excluded.role,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(operatorId, role, now(), context.actor.id),
    commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result)])
  return result
}
