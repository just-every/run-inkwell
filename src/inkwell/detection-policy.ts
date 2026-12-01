import { insist, now, type Env } from './model'
import { atomic, commandWrite, roleGuard } from './storage'
import type { CommandContext } from './envelopes'

export async function detectionPolicy(env: Env) {
  const { results } = await env.DB.prepare("SELECT key,value FROM iw_settings WHERE key IN ('healthcare','document_detection','document_detection_healthcare')")
    .all<{ key: string; value: string }>()
  const settings = new Map(results.map(row => [row.key, row.value === 'true']))
  const healthcare = settings.get('healthcare') === true
  return { enabled: settings.get(healthcare ? 'document_detection_healthcare' : 'document_detection') === true, healthcare }
}

export async function setDetectionPolicy(env: Env, context: CommandContext, input: Record<string, unknown>) {
  const roles = ['owner', 'admin']
  insist(roles.includes(context.actor.role) && context.actor.sessionId && !context.actor.agentId,
    'Only a signed-in owner or admin can change document suggestions.', 403)
  insist(typeof input.enabled === 'boolean' && typeof input.healthcare === 'boolean', 'Choose whether to enable local document suggestions.')
  const policy = { enabled: input.enabled, healthcare: input.healthcare }
  const key = policy.healthcare ? 'document_detection_healthcare' : 'document_detection'
  const profileGuard = {
    sql: "COALESCE((SELECT value FROM iw_settings WHERE key='healthcare'),'false')=?",
    values: [String(policy.healthcare)],
  }
  const result = { policy }
  await atomic(env.DB, [roleGuard(context.actor, roles), profileGuard], [
    env.DB.prepare('INSERT INTO iw_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(key, String(policy.enabled), now(), context.actor.id),
    commandWrite(env.DB, context.actor.id, context.commandId, context.fingerprint, result),
  ])
  return result
}
