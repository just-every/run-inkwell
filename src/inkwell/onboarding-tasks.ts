import { handoffHold } from './approved-revision'
import { id, insist, now, text, type Actor, type Env, type Envelope } from './model'
import { listPeople } from './members'
import { atomic, commandWrite, previousCommand, roleGuard, type Guard } from './storage'
import { loadTemplate } from './templates'
import type { CommandContext } from './envelopes'

export type OnboardingRule = { revision: string; enabled: number; title: string; assigneeId: string; dueDays: number }
export type OnboardingRulesView = { rule: OnboardingRule | null; people: { id: string; name: string; email: string }[] }
export type OnboardingReceipt = {
  id: string; state: 'assigned' | 'rule_revoked' | 'member_inactive'; at: string
  envelopeId: string | null; envelopeTitle: string | null; signedSha256: string | null
  taskTitle: string | null; assigneeName: string | null; dueDate: string | null
}
export type OnboardingActivity = { receipts: OnboardingReceipt[]; nextCursor: string | null }

const readRule = (env: Env, templateId: string) => env.DB.prepare(
  'SELECT revision,enabled,title,assignee_id AS assigneeId,due_days AS dueDays FROM iw_onboarding_rules WHERE template_id=?',
).bind(templateId).first<OnboardingRule>()

export async function onboardingRuleView(env: Env, actor: Actor, templateId: string): Promise<OnboardingRulesView> {
  await loadTemplate(env, actor, templateId, 'manage')
  const [rule, people] = await Promise.all([readRule(env, templateId), listPeople(env)])
  return { rule, people }
}

export async function saveOnboardingRule(env: Env, context: CommandContext, templateId: string, input: Record<string, unknown>) {
  const { actor, commandId, fingerprint } = context
  const previous = await previousCommand(env.DB, actor.id, commandId, fingerprint)
  if (previous) return previous as OnboardingRule
  await loadTemplate(env, actor, templateId, 'manage')
  const before = await readRule(env, templateId)
  insist(input.revision === (before?.revision ?? null), 'The onboarding rule changed. Reopen it before saving.', 409)
  insist(typeof input.enabled === 'boolean', 'Choose whether to enable or revoke the onboarding rule.')
  const guards: Guard[] = [
    roleGuard(actor, ['owner']),
    { sql: 'EXISTS(SELECT 1 FROM iw_templates WHERE id=?)', values: [templateId] },
    { sql: '(SELECT revision FROM iw_onboarding_rules WHERE template_id=?) IS ?', values: [templateId, before?.revision ?? null] },
  ]
  const revision = id()
  let rule: OnboardingRule
  if (input.enabled) {
    const title = text(input.title, 'a task title', 120).replace(/\s+/g, ' ')
    const assigneeId = text(input.assigneeId, 'a workspace member', 100)
    const dueDays = input.dueDays
    insist(typeof dueDays === 'number' && Number.isInteger(dueDays) && dueDays >= 1 && dueDays <= 365, 'Choose a due date from 1 to 365 days after signing.')
    const member = { sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND status='active')", values: [assigneeId] }
    insist(await env.DB.prepare('SELECT 1 WHERE ' + member.sql).bind(assigneeId).first(), 'Choose an active workspace member.', 404)
    guards.push(member)
    rule = { revision, enabled: 1, title, assigneeId, dueDays }
  } else {
    insist(before?.enabled, 'There is no active onboarding rule to revoke.', 409)
    rule = { ...before, revision, enabled: 0 }
  }
  await atomic(env.DB, guards, [
    env.DB.prepare(`INSERT INTO iw_onboarding_rules(template_id,revision,enabled,title,assignee_id,due_days) VALUES(?,?,?,?,?,?)
      ON CONFLICT(template_id) DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,title=excluded.title,
      assignee_id=excluded.assignee_id,due_days=excluded.due_days`).bind(templateId, rule.revision, rule.enabled, rule.title, rule.assigneeId, rule.dueDays),
    env.DB.prepare('INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json) VALUES(?,?,?,?,?,?,?)')
      .bind(id().replaceAll('-', ''), now(), actor.id, rule.enabled ? 'onboarding.rule_saved' : 'onboarding.rule_revoked', templateId, before && JSON.stringify(before), JSON.stringify(rule)),
    commandWrite(env.DB, actor.id, commandId, fingerprint, rule),
  ])
  return rule
}

/** Capture the current standing grant in the same transaction that approves the template envelope for sending. */
export function onboardingSendWrites(env: Env, envelope: Envelope) {
  if (envelope.testMode || !envelope.template) return []
  return [
    // A held or rejected send can be confirmed again under the rule in force at that new approval.
    env.DB.prepare("DELETE FROM iw_onboarding_handoffs WHERE envelope_id=? AND state='pending'").bind(envelope.id),
    env.DB.prepare(`INSERT INTO iw_onboarding_handoffs(envelope_id,id,template_id,rule_revision)
      SELECT ?,?,template_id,revision FROM iw_onboarding_rules WHERE template_id=? AND enabled=1`)
      .bind(envelope.id, id(), envelope.template.id),
  ]
}

/** Settle the captured handoff in the signing transaction. A changed grant or inactive assignee yields only a receipt. */
export function onboardingCompletionWrite(env: Env, envelope: Envelope, completedAt: string, signedSha256: string) {
  // A completion must include a signature and clear the revision handoff gate.
  if (handoffHold(envelope) || !envelope.signers.some(signer => signer.signedAt)) {
    return env.DB.prepare("DELETE FROM iw_onboarding_handoffs WHERE envelope_id=? AND state='pending'").bind(envelope.id)
  }
  return env.DB.prepare(`WITH outcome AS (
    SELECT h.envelope_id,r.title,r.assignee_id,r.due_days,o.display_name,
      CASE WHEN r.revision IS NULL THEN 'rule_revoked' WHEN o.id IS NULL THEN 'member_inactive' ELSE 'assigned' END AS state
    FROM iw_onboarding_handoffs h
    LEFT JOIN iw_onboarding_rules r ON r.template_id=h.template_id AND r.revision=h.rule_revision AND r.enabled=1
    LEFT JOIN oa_operators o ON o.id=r.assignee_id AND o.status='active'
    WHERE h.envelope_id=?1 AND h.state='pending'
  )
  UPDATE iw_onboarding_handoffs AS h
    SET state=outcome.state,at=?2,signed_sha256=?3,
      task_title=CASE WHEN outcome.state='assigned' THEN outcome.title END,
      assignee_id=CASE WHEN outcome.state='assigned' THEN outcome.assignee_id END,
      assignee_name=CASE WHEN outcome.state='assigned' THEN outcome.display_name END,
      due_date=CASE WHEN outcome.state='assigned' THEN date(?2,'+'||outcome.due_days||' days') END
    FROM outcome WHERE h.envelope_id=outcome.envelope_id`).bind(envelope.id, completedAt, signedSha256)
}

export async function onboardingActivity(env: Env, actor: Actor, cursor: string | null): Promise<OnboardingActivity> {
  const [at, receiptId, extra] = cursor?.split('/') ?? []
  insist(!cursor || (at && !Number.isNaN(Date.parse(at)) && receiptId && /^[a-f0-9-]{36}$/.test(receiptId) && extra === undefined), 'Provide a valid activity cursor.')
  const rows = (await env.DB.prepare(`WITH visible AS (
    SELECT h.*,json_extract(e.data,'$.title') AS envelope_title,COALESCE(h.assignee_name,o.display_name) AS receipt_assignee_name,
      (?1 IN ('owner','admin','viewer') OR json_extract(e.data,'$.createdBy')=?2 OR s.access IS NOT NULL
        OR EXISTS (SELECT 1 FROM json_each(e.data,'$.events') event,
          json_each(event.value,'$.detail.steps') step
          WHERE json_extract(event.value,'$.action')='envelope.internal_approval_requested'
            AND json_extract(step.value,'$.approver')=?2)) AS can_open
    FROM iw_onboarding_handoffs h
    JOIN iw_envelopes e ON e.id=h.envelope_id
    LEFT JOIN oa_operators o ON o.id=h.assignee_id
    LEFT JOIN iw_effective_shares s ON s.envelope_id=e.id AND s.operator_id=?2
    WHERE h.state<>'pending' AND (?1 IN ('owner','admin') OR h.assignee_id=?2
      OR (?1='sender' AND (json_extract(e.data,'$.createdBy')=?2 OR s.access='edit')))
      AND (?3 IS NULL OR (h.at,h.id)<(?3,?4))
  )
  SELECT id,state,at,task_title AS taskTitle,receipt_assignee_name AS assigneeName,due_date AS dueDate,
    CASE WHEN can_open THEN envelope_id END AS envelopeId,
    CASE WHEN can_open THEN envelope_title END AS envelopeTitle,
    CASE WHEN can_open THEN signed_sha256 END AS signedSha256
  FROM visible ORDER BY at DESC,id DESC LIMIT 51`).bind(actor.role, actor.id, at ?? null, receiptId ?? null).all<OnboardingReceipt>()).results
  const receipts = rows.slice(0, 50)
  const last = receipts.at(-1)
  return { receipts, nextCursor: rows.length > 50 && last ? `${last.at}/${last.id}` : null }
}
