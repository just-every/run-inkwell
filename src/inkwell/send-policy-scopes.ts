import { id, insist, now, Refusal, text, type Actor, type Env } from './model'
import { atomic, commandWrite, memberRoleSql, roleGuard, type Guard } from './storage'
import type { CommandContext } from './envelopes'

/** ADMIN-004 / ADMIN-008: groups can assign a permission profile to all their current members. */
export interface SenderPermissions { templatesOnly: boolean; bulkSend: boolean }
export interface SendPolicyScope {
  id: string; kind: 'group' | 'profile'; name: string; members: string[]; version: number; actor: string; at: string
  profileId?: string | null
  permissions?: SenderPermissions
}
export const encodedScope = (scope: Pick<SendPolicyScope,'kind'|'id'>) => `${scope.kind}:${scope.id}`
export async function sendPolicyScopes(env: Env): Promise<SendPolicyScope[]> {
  return (await env.DB.prepare('SELECT data FROM iw_send_policy_scopes ORDER BY kind,name,id').all<{data:string}>()).results.map(row => JSON.parse(row.data))
}
export async function saveSendPolicyScope(env: Env, context: CommandContext, input: Record<string,unknown>) {
  const actor = context.actor
  insist(Boolean(actor.sessionId) && !actor.apiKeyId && !actor.agentId && ['owner','admin'].includes(actor.role), 'Only a signed-in owner or admin can manage member groups or profiles.', 403)
  insist(input.kind === 'group' || input.kind === 'profile', 'Choose a member group or permission profile.')
  const scopeId = input.id === undefined ? id() : text(input.id,'a group or profile ID',100)
  const row = await env.DB.prepare('SELECT data FROM iw_send_policy_scopes WHERE id=?').bind(scopeId).first<{data:string}>()
  const before = row ? JSON.parse(row.data) as SendPolicyScope : undefined
  insist(input.id === undefined || before, 'Group or profile not found.',404)
  insist(!before || before.kind === input.kind, 'A group or profile cannot change kind.',409)
  insist(input.expectedVersion === (before?.version ?? 0), 'This membership changed. Refresh and try again.',409)
  insist(Array.isArray(input.members) && input.members.length <= 1000 && input.members.every(member => typeof member === 'string'), 'Choose up to 1,000 current members.')
  const members = [...new Set(input.members as string[])].sort()
  const membershipGuards: Guard[] = [{sql:"NOT EXISTS(SELECT 1 FROM json_each(?) member WHERE NOT EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=member.value AND o.status='active'))",values:[JSON.stringify(members)]}]
  const membership=membershipGuards[0]
  insist(await env.DB.prepare(`SELECT 1 WHERE ${membership.sql}`).bind(...membership.values).first(),'Every selected member must be active.')
  // Removing a constraint can widen authority, so all membership saves use a fresh administrator sign-in.
  const fresh: Guard = {sql:'EXISTS(SELECT 1 FROM oa_sessions WHERE id=? AND created_at>=?)',values:[actor.sessionId,Date.now()-15*60_000]}
  insist(await env.DB.prepare(`SELECT 1 WHERE ${fresh.sql}`).bind(...fresh.values).first(),'Sign in again: group/profile membership changes need a sign-in from the last 15 minutes.',403)
  const after: SendPolicyScope = {id:scopeId,kind:input.kind,name:text(input.name,'a group or profile name',100),members,version:(before?.version??0)+1,actor:actor.id,at:now()}
  const profileGuards: Guard[] = []
  if (after.kind === 'group') {
    const profileId = input.profileId === undefined ? before?.profileId : input.profileId
    insist(profileId == null || typeof profileId === 'string' && profileId.length <= 100, 'Choose an existing permission profile.')
    insist(input.permissions === undefined, 'Set sender permissions on a profile.')
    if (profileId !== undefined) after.profileId = profileId
    if (typeof profileId === 'string') {
      const profile: Guard = {sql:"EXISTS(SELECT 1 FROM iw_send_policy_scopes WHERE id=? AND kind='profile')",values:[profileId]}
      insist(await env.DB.prepare(`SELECT 1 WHERE ${profile.sql}`).bind(...profile.values).first(), 'Choose an existing permission profile.')
      profileGuards.push(profile)
    }
  } else {
    insist(input.profileId === undefined, 'Assign a profile to a member group.')
    const permissions = input.permissions === undefined ? before?.permissions : input.permissions
    if (permissions !== undefined) {
      insist(typeof permissions === 'object' && permissions !== null && 'templatesOnly' in permissions && typeof permissions.templatesOnly === 'boolean' && 'bulkSend' in permissions && typeof permissions.bulkSend === 'boolean', 'Choose both sender permission settings.')
      after.permissions = {templatesOnly:permissions.templatesOnly,bulkSend:permissions.bulkSend}
    }
  }
  const result = {scope:after}
  await atomic(env.DB,[roleGuard(actor,['owner','admin']),fresh,...membershipGuards,...profileGuards,{sql:'COALESCE((SELECT version FROM iw_send_policy_scopes WHERE id=?),0)=?',values:[scopeId,before?.version??0]}],[
    env.DB.prepare('INSERT INTO iw_send_policy_scopes(id,kind,name,version,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,version=excluded.version,data=excluded.data').bind(scopeId,after.kind,after.name,after.version,JSON.stringify(after)),
    env.DB.prepare('INSERT INTO iw_send_policy_scope_versions(id,version,actor,at,before_value,after_value) VALUES(?,?,?,?,?,?)').bind(scopeId,after.version,actor.id,after.at,before?JSON.stringify(before):null,JSON.stringify(after)),
    holdUnsentBulkRows(env,after,before),
    ...suspendNarrowedCredentials(env,after,before),
    commandWrite(env.DB,actor.id,context.commandId,context.fingerprint,result),
  ])
  return result
}

const memberOf = (scope: string, principal: string) =>
  `EXISTS(SELECT 1 FROM json_each(${scope}.data,'$.members') WHERE value=${principal})`
const appliesTo = (scope: string, principal: string, table = 'iw_send_policy_scopes') =>
  `(${memberOf(scope,principal)} OR (${scope}.kind='profile' AND EXISTS(
    SELECT 1 FROM ${table} g WHERE g.kind='group'
    AND json_extract(g.data,'$.profileId')=${scope}.id AND ${memberOf('g',principal)})))`
const profilePermission = (permission: keyof SenderPermissions, principal: string, table = 'iw_send_policy_scopes') =>
  `EXISTS(SELECT 1 FROM ${table} s WHERE s.kind='profile'
    AND json_type(s.data,'$.permissions.${permission}')='true' AND ${appliesTo('s',principal,table)})`

const previousScopes = `WITH previous_scopes AS (
  SELECT id,kind,data FROM iw_send_policy_scopes WHERE id!=?
  UNION ALL SELECT ?,?,? WHERE ? IS NOT NULL
)`
const previousScopeValues = (after: SendPolicyScope, before?: SendPolicyScope) =>
  [after.id,after.id,before?.kind??null,before?JSON.stringify(before):null,before?.id??null]

function holdUnsentBulkRows(env: Env, after: SendPolicyScope, before?: SendPolicyScope) {
  // Record the hold in the same write as the revocation, even if permission returns before the next release.
  return env.DB.prepare(`${previousScopes}
    UPDATE iw_bulk_batches AS b SET state='held' WHERE state='approved'
    AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=b.owner AND o.role='member')
    AND NOT ${profilePermission('bulkSend','b.owner')}
    AND ${profilePermission('bulkSend','b.owner','previous_scopes')}
    AND EXISTS(SELECT 1 FROM json_each(b.validation_json) v WHERE v.type='null' AND NOT EXISTS(
      SELECT 1 FROM iw_bulk_rows r LEFT JOIN iw_envelopes e ON e.id=r.envelope_id
      WHERE r.batch_id=b.id AND r.row_number=v.key AND (
        e.id IS NULL OR (json_extract(e.data,'$.status')!='prepared' AND json_type(e.data,'$.scheduled') IS NULL)
      )
    ))`).bind(...previousScopeValues(after,before))
}

function suspendNarrowedCredentials(env: Env, after: SendPolicyScope, before?: SendPolicyScope) {
  const narrowedSender = `WHERE k.member_role='sender' AND k.suspended_at IS NULL AND k.revoked_at IS NULL
    AND EXISTS(SELECT 1 FROM json_each(k.scopes) WHERE value IN ('envelopes:prepare','envelopes:send'))
    AND ${profilePermission('templatesOnly','k.member_id')}
    AND NOT ${profilePermission('templatesOnly','k.member_id','previous_scopes')}`
  const values = previousScopeValues(after,before)
  return [
    env.DB.prepare(`${previousScopes} UPDATE iw_api_keys AS k SET suspended_at=?,version=version+1 ${narrowedSender}`)
      .bind(...values,after.at),
    env.DB.prepare(`${previousScopes} UPDATE iw_oauth_grants AS k SET suspended_at=? ${narrowedSender}`)
      .bind(...values,Date.parse(after.at)),
  ]
}

/** Match the complete current membership set, including a scope assigned concurrently with a release. */
export async function principalScopes(env: Env, principal: string) {
  const current = `FROM iw_send_policy_scopes s CROSS JOIN (SELECT ? AS id) p WHERE ${appliesTo('s','p.id')} ORDER BY s.id`
  const rows = (await env.DB.prepare(`SELECT s.data ${current}`).bind(principal).all<{data:string}>()).results
  const list = rows.map(row => JSON.parse(row.data) as SendPolicyScope)
  const fence: Guard = {sql:`COALESCE((SELECT group_concat(id||':'||version,',') FROM (SELECT s.id,s.version ${current})),'')=?`,values:[principal,list.map(scope=>`${scope.id}:${scope.version}`).join(',')]}
  return {list,fence}
}

export function senderPermissions(role: string, scopes: SendPolicyScope[]): SenderPermissions {
  if (role === 'owner' || role === 'admin') return {templatesOnly:false,bulkSend:true}
  return {
    templatesOnly: role === 'sender' && scopes.some(scope => scope.permissions?.templatesOnly),
    bulkSend: role === 'sender' && scopes.some(scope => scope.permissions?.bulkSend),
  }
}

export async function adHocPreparationGuard(env: Env, actor: Actor): Promise<Guard[]> {
  if (actor.role !== 'sender') return []
  const {list,fence} = await principalScopes(env,actor.id)
  if (senderPermissions(actor.role,list).templatesOnly) throw templatesOnlyRefusal()
  return [fence]
}

export const templatesOnlyRefusal = () =>
  new Refusal('Your sender profile requires an existing template. Open Templates to prepare an envelope.',403,'templates_only')

// The approving session may be gone when a scheduled send or internal approval releases.
export async function sendingRole(env: Env, principal: string) {
  const roleSql = `SELECT CASE WHEN o.role='member' THEN ${memberRoleSql('o.id')} ELSE o.role END AS role FROM oa_operators o WHERE o.id=? AND o.status='active'`
  const role = await env.DB.prepare(roleSql).bind(principal).first<string>('role')
  return {role:role ?? '',fence:{sql:`COALESCE((${roleSql}),'')=?`,values:[principal,role ?? '']} satisfies Guard}
}
