import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from '../first-run.json'
import { withAuditDatabase } from './account-audit-db'
import { firstRunContact } from './contacts'

const profileKey = 'signing_portal'
const installer = 'rer:company-setup'
type SigningPortal = { email?: string }

export const companyContent = (firstRun as typeof firstRun & { content?: FirstRunContent }).content

export async function signingPortal({ DB, RER_DEMO }: { DB: D1Database; RER_DEMO?: string }): Promise<SigningPortal | undefined> {
  if (!companyContent || RER_DEMO === '1') return
  const row = await DB.prepare('SELECT value FROM iw_settings WHERE key=?').bind(profileKey).first<{ value: string }>()
  return row ? JSON.parse(row.value) as SigningPortal : undefined
}

export async function applyFirstRun({ DB }: { DB: D1Database }, content: FirstRunContent) {
  const db = withAuditDatabase(DB, { kind: 'system', id: installer })
  const at = new Date().toISOString()
  const profile: SigningPortal = typeof content.email === 'string' ? { email: content.email } : {}
  const people = Array.isArray(content.people) ? content.people : []
  const contacts = people.filter(person => typeof person?.email === 'string')
  const company = typeof content.name === 'string' ? content.name : null

  // The profile is the durable fence. The whole batch runs atomically, so a
  // retry or another isolate cannot seed again, including after a contact is removed.
  const unseeded = 'NOT EXISTS (SELECT 1 FROM iw_settings WHERE key=?)'
  await db.batch([
    ...contacts.map(person => firstRunContact(db, { name: person.name, email: person.email, company }, installer, at, profileKey)),
    db.prepare(`INSERT INTO iw_account_audit(id,at,actor_id,action,target,after_json)
      SELECT lower(hex(randomblob(16))),?,?, 'contacts.seeded','contacts',
        json_object('count',count(*),'supplied',?,'alreadyPresent',?-count(*),'missingEmail',?)
      FROM iw_contacts WHERE created_by=? AND created_at=?
      HAVING ?>0 AND ${unseeded}`).bind(
      at, installer, people.length, contacts.length, people.length - contacts.length, installer, at, people.length, profileKey,
    ),
    db.prepare('INSERT INTO iw_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO NOTHING')
      .bind(profileKey, JSON.stringify(profile), at, installer),
  ])
}
