import type { Actor, Env } from './model'
import type { Guard } from './storage'

// SQLite supplies the write-time clock, while Date.now also lets the public
// Worker tests move forward to an actual expiry boundary.
export const oauthClock = "max(?,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))"
export const oauthMemberRole = "CASE WHEN o.role='member' THEN COALESCE((SELECT role FROM iw_member_roles WHERE operator_id=o.id),'viewer') ELSE o.role END"
export const oauthGrantJoins = `
 JOIN iw_oauth_clients c ON c.id=g.client_id
 JOIN oa_operators o ON o.id=g.member_id AND o.version=g.member_version`
export const liveOAuthGrant = `g.revoked_at IS NULL AND g.suspended_at IS NULL AND c.disabled_at IS NULL
 AND o.status='active' AND ${oauthMemberRole}=g.member_role
 AND (g.member_role<>'sender' OR EXISTS(SELECT 1 FROM iw_api_key_permissions p WHERE p.member_id=g.member_id AND p.enabled=1))
 AND g.expires_at>${oauthClock}`
export const oauthScope = 'EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value=?)'

export function oauthAccessGuard(actor: Actor, grant: NonNullable<Actor['oauth']>): Guard {
  const at = Date.now()
  return {
    sql: `EXISTS(SELECT 1 FROM iw_oauth_tokens t JOIN iw_oauth_grants g ON g.id=t.grant_id${oauthGrantJoins}
      WHERE g.id=? AND g.member_id=? AND g.member_version=? AND t.access_hash=?
      AND ${liveOAuthGrant} AND t.access_expires_at>${oauthClock} AND ${oauthScope})`,
    values: [grant.grantId, actor.id, actor.version, grant.accessHash, at, at, actor.apiScope],
  }
}

/** Deferred releases rely on the live grant. The requesting access token is also fenced for immediate writes. */
export async function oauthSendCredential(env: Env, grantId: string, principal: string) {
  const guard: Guard = {
    sql: `EXISTS(SELECT 1 FROM iw_oauth_grants g${oauthGrantJoins}
      WHERE g.id=? AND g.member_id=? AND ${liveOAuthGrant} AND ${oauthScope})`,
    values: [grantId, principal, Date.now(), 'envelopes:send'],
  }
  const row = await env.DB.prepare(`SELECT g.client_id,g.member_version FROM iw_oauth_grants g WHERE g.id=?`)
    .bind(grantId).first<{client_id: string; member_version: number}>()
  const active = Boolean(await env.DB.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first())
  return { record: row ? { kind: 'oauth_grant' as const, id: grantId, clientId: row.client_id, version: 1, memberVersion: row.member_version } : null, active, guard }
}
