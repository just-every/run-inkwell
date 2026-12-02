import type { PeopleAdapter, Person } from './types.ts'
import { isActiveOperator, type Operator as NativeOperator } from '../operator-auth/index.mjs'

interface Operator { id: string; email: string; displayName: string; role: string; status: string }
/** Business subjects bind through settings; native ids survive changes of address. */
export function operatorAuthPeople(options: { db: D1Database; allowList?: string[]; session(request: Request): Promise<{ operator: Operator } | null> }): PeopleAdapter {
  const person = (operator: Operator): Person => ({ id: operator.id, email: operator.email, name: operator.displayName, role: operator.role, active: isActiveOperator(operator as NativeOperator, options.allowList) })
  const read = async (id: string) => {
    const operator = await options.db.prepare('SELECT id,email,display_name AS displayName,role,status FROM oa_operators WHERE id=?').bind(id).first<Operator>()
    return operator ? person(operator) : null
  }
  const owner = () => options.db.prepare(`SELECT o.id FROM oa_operators o LEFT JOIN oa_bootstrap b ON b.claim_id=o.id
    WHERE o.role='owner' ORDER BY b.claim_id IS NULL,o.created_at,o.id LIMIT 1`).first<{ id: string }>()
  const businessOwner = async () => (await options.db.prepare('SELECT owner_id FROM bs_settings WHERE singleton=1').first<{ owner_id: string | null }>())?.owner_id ?? null
  return {
    person: read,
    // A missing settings row is a stopped Business (Base d2b8df88): only a present row with stopped=0 admits Business authority.
    async businessStopped() { return (await options.db.prepare('SELECT stopped FROM bs_settings WHERE singleton=1').first<{ stopped: number }>())?.stopped !== 0 },
    async sponsor({ sub }) {
      // Keep subject mapping for signed policy adoption after the door stops admitting Business calls.
      if (await businessOwner() === sub) {
        const installationOwner = await owner()
        return installationOwner ? read(installationOwner.id) : null
      }
      const row = await options.db.prepare("SELECT operator_id FROM bs_team WHERE business_id=? AND state<>'conflict'").bind(sub).first<{ operator_id: string | null }>()
      return row?.operator_id ? read(row.operator_id) : null
    },
    async businessMember(person) {
      const id = await businessOwner()
      if (id && (await owner())?.id === person.id) return { id, role: 'owner' }
      const row = await options.db.prepare("SELECT business_id,business_role FROM bs_team WHERE operator_id=? AND state<>'conflict' AND business_id IS NOT NULL").bind(person.id).first<{ business_id: string; business_role: string }>()
      return row ? { id: row.business_id, role: row.business_role === 'admin' ? 'editor' : null } : null
    },
    async session(request) {
      const session = await options.session(request)
      if (!session) return null
      const current = await read(session.operator.id)
      return current?.active ? current : null
    },
  }
}
