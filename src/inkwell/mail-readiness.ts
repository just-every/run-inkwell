import { parseAddress } from '../modules/mail/src/core/validation.mjs'
import { checkDns } from '../modules/mail/src/doctor/dns.mjs'
import { dnsPlan, recordPlan } from '../modules/mail/src/doctor/records.mjs'
import { insist, now, Refusal, type Env } from './model'
import { atomic } from './storage'

export const mailChecks = ['spf', 'dkim', 'dmarc'] as const
type Check = typeof mailChecks[number]
type RecordValue = { type: 'TXT' | 'CNAME'; name: string; value: string }
type Records = Record<Check, RecordValue[]>
type Result = { id: Check; status: 'pass' | 'fail' | 'not_checked'; records: RecordValue[]; nextSteps: string[];
  evidence: { checks?: { state: 'match' | 'missing' | 'mismatch' | 'error' }[] } }
type MailBindings = Pick<Env, 'DB' | 'MAIL_FROM' | 'MAIL_PROVIDER'>
type Sender = { provider: string; domain: string }
type Stored = { records: string; override_reason: string | null; override_at: string | null }

export function productionMail(env: MailBindings) {
  return Boolean(env.MAIL_PROVIDER && !['development', 'none'].includes(env.MAIL_PROVIDER))
}

function sendingDomain(env: MailBindings): Sender | null {
  if (!env.MAIL_PROVIDER || !productionMail(env) || !env.MAIL_FROM) return null
  try { return { provider: env.MAIL_PROVIDER, domain: parseAddress(env.MAIL_FROM).email.split('@')[1].toLowerCase() } }
  catch { return null }
}

async function readinessState(db: D1Database, sender: Sender) {
  const [stored, first] = await Promise.all([
    db.prepare('SELECT records, override_reason, override_at FROM iw_mail_readiness WHERE provider=? AND domain=?')
      .bind(sender.provider, sender.domain).first<Stored>(),
    db.prepare('SELECT sent_at FROM iw_first_mail_invitation WHERE singleton=1').first<string>('sent_at'),
  ])
  return { stored, first }
}

async function checkRecords(sender: Sender, stored: Stored | null) {
  // Use the bundled doctor's DNS path by itself. A readiness inspection never runs its send/readback probe.
  const plan = dnsPlan(sender.domain, sender.provider, recordPlan(stored ? JSON.parse(stored.records) : undefined))
    .filter(item => item.id !== 'mx')
  return await checkDns(plan, {}) as Result[]
}

const passed = (checks: Result[]) => checks.every(check => check.status === 'pass')

export async function mailReadiness(env: MailBindings) {
  const sender = sendingDomain(env)
  if (!sender) return null
  const { stored, first } = await readinessState(env.DB, sender)
  const checks = await checkRecords(sender, stored)
  return { ...sender, checks, ready: passed(checks), first, override: stored?.override_reason
    ? { reason: stored.override_reason, at: stored.override_at! } : null }
}

export async function invitationReady(env: MailBindings) {
  if (!productionMail(env)) return true
  const sender = sendingDomain(env)
  if (!sender) return false
  const { stored, first } = await readinessState(env.DB, sender)
  return Boolean(first || stored?.override_reason) || passed(await checkRecords(sender, stored))
}

export const mailReadinessMessage = 'Mail setup is incomplete. Ask the owner to open Settings → Mail readiness and fix SPF, DKIM and DMARC, or record an override.'

export async function requireInvitationReadiness(env: MailBindings) {
  if (!await invitationReady(env)) throw new Refusal(mailReadinessMessage, 409, 'mail_not_ready')
}

export async function saveMailReadiness(env: MailBindings, actor: string, form: FormData) {
  const sender = sendingDomain(env)
  insist(sender, 'Configure a production mail provider and From address first.', 409)
  const owner = { sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND role='owner' AND status='active')", values: [actor] }
  if (form.get('action') === 'records') {
    let records: Records
    try {
      const input = Object.fromEntries(mailChecks.map(check => {
        const lines = form.get(check)
        insist(typeof lines === 'string' && lines.length <= 16000, 'Invalid DNS records.')
        return [check, lines.split(/\r?\n/).filter(line => line.trim()).map(line => {
          const record = /^(TXT|CNAME)[ \t]+(\S+)[ \t]+(.+)$/.exec(line.trim())
          insist(record, 'Invalid DNS record.')
          return { type: record[1], name: record[2], value: record[3] }
        })]
      }))
      const plan = recordPlan(input)
      records = { spf: plan.spf, dkim: plan.dkim, dmarc: plan.dmarc }
      insist(records.dmarc.every(record => record.name === '_dmarc.' + sender.domain), 'Invalid DMARC name.')
    } catch {
      throw new Refusal('Use one record per line in the form TYPE NAME VALUE. Enter unquoted TXT values and use the displayed sending domain for DMARC.')
    }
    await atomic(env.DB, [owner], [env.DB.prepare(`INSERT INTO iw_mail_readiness(provider, domain, records) VALUES (?, ?, ?)
      ON CONFLICT(provider, domain) DO UPDATE SET records=excluded.records`).bind(sender.provider, sender.domain, JSON.stringify(records))])
    return
  }
  const reason = form.get('reason')
  insist(form.get('action') === 'override' && form.get('confirm') === 'yes' &&
    typeof reason === 'string' && reason.trim().length > 0 && reason.trim().length <= 500, 'Confirm the override and give a reason of up to 500 characters.')
  await atomic(env.DB, [owner], [env.DB.prepare(`INSERT INTO iw_mail_readiness(provider, domain, records, override_by, override_at, override_reason)
    SELECT ?, ?, '{}', ?, ?, ? WHERE NOT EXISTS(SELECT 1 FROM iw_first_mail_invitation)
    ON CONFLICT(provider, domain) DO UPDATE SET override_by=excluded.override_by, override_at=excluded.override_at,
      override_reason=excluded.override_reason WHERE iw_mail_readiness.override_at IS NULL`).bind(sender.provider, sender.domain, actor, now(), reason.trim())])
}
