import type { Env } from '../model'
import type { D1ImportContext, ImportPlan } from '../../modules/import-kit/src/d1/index'
import { stored } from '../../modules/import-kit/src/d1/jobs'
import { atomic } from '../storage'
import { confirmOwner, ownerPredicate } from './auth'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { PANDADOC_NAMESPACE, type PandaDocArchive } from './pandadoc-csv'
import { missingTerminalTime } from '../retention-imported-envelope'
import { ACROBAT_CSV_NAMESPACE } from './acrobat-csv'

export type ImportedEnd = { id: string; at: string; basis?: typeof missingTerminalTime }
export type ArchiveClock = { job_id: string; namespace: string | null; records: string; imported_at: string | null; due: string | null; warned_at: string | null; purge_at: string | null }
async function registerArchiveClock(env: Env, session: Session, job: string, plan: ImportPlan) {
 const importedAt = new Date().toISOString()
 const records: ImportedEnd[] = plan.entries.flatMap(e => e.effects.filter(f => f.targetKind === 'archive').map(f => {
  if (plan.namespace === ACROBAT_CSV_NAMESPACE) return { id: f.targetId, at: importedAt, basis: missingTerminalTime }
  if (plan.namespace === PANDADOC_NAMESPACE) return { id: f.targetId, at: (f.value as unknown as PandaDocArchive).terminalAt ?? importedAt }
  return { id: f.targetId, at: String((f.value as Record<string, unknown>).completedAt) }
 }))
 const predicate = ownerPredicate(session)
 await atomic(env.DB, [{ sql: predicate.sql, values: predicate.params ?? [] }], [env.DB.prepare('INSERT OR IGNORE INTO iw_import_retention(job_id,records,imported_at) VALUES(?,?,?)').bind(job, JSON.stringify(records), importedAt)])
}
export async function archiveClocks(env: Env) {
 return (await env.DB.prepare('SELECT r.job_id,j.namespace,r.records,r.imported_at,r.due,r.warned_at,r.purge_at FROM iw_import_retention r LEFT JOIN ik_jobs j ON j.id=r.job_id WHERE r.purged_at IS NULL ORDER BY r.job_id').all<ArchiveClock>()).results
}
/** Shared targets connect archives: no shared original is withdrawn before its latest envelope is due. */
export function archiveGroups(rows: ArchiveClock[]) {
 const groups: ArchiveClock[][] = []
 for (const row of rows) {
  const ids = new Set((JSON.parse(row.records) as ImportedEnd[]).map(r => r.id)), joined: ArchiveClock[] = [row]
  for (let i = groups.length - 1; i >= 0; i--) if (groups[i].some(g => (JSON.parse(g.records) as ImportedEnd[]).some(r => ids.has(r.id)))) {
   for (const g of groups.splice(i, 1)[0]) { joined.push(g); for (const r of JSON.parse(g.records) as ImportedEnd[]) ids.add(r.id) }
   // Revisit earlier groups through the growing set; existing groups are disjoint.
  }
  groups.push(joined.sort((a,b) => a.job_id.localeCompare(b.job_id)))
 }
 return groups
}
export function groupRecords(group: ArchiveClock[]) {
 const records = new Map<string, ImportedEnd>()
 for (const g of group) for (const r of JSON.parse(g.records) as ImportedEnd[]) {
  if (!Number.isFinite(Date.parse(r.at))) throw new Error('Imported terminal timestamp is invalid.')
  const previous = records.get(r.id)
  // A second export of the same agreement cannot restart its elapsed retention time.
  if (!previous || (g.namespace === ACROBAT_CSV_NAMESPACE ? r.at < previous.at : r.at > previous.at)) records.set(r.id, r)
 }
 return [...records.values()]
}

/** Recover a crash between durable job creation and clock registration before resume can write effects. */
export async function recoverArchiveClock(env:Env, session:Session, job:string, context:D1ImportContext, reviewedPlan?:ImportPlan) {
 if (await env.DB.prepare('SELECT 1 FROM iw_import_retention WHERE job_id=?').bind(job).first()) return
 await confirmOwner(env,session)
 const plan=reviewedPlan ?? (await stored(job,context)).plan
 await registerArchiveClock(env,session,job,plan)
}
