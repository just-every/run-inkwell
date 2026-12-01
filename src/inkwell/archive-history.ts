import { workerMigrations } from '@runeditrun/rer/modules/portability/worker-history'
import policy from './archive-policy.mjs'

export function archiveMigrations(db: D1Database) {
  return async () => workerMigrations(db, policy, (await import('virtual:rer-legacy-migration-evidence')).default)
}
