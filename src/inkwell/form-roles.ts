import type { Role } from './templates'

export function isPublicFormRole(role: Role) {
  return !role.action && !role.sms && !role.accessCode && !role.witnesses && !role.unresolvedIdentity && !role.delegates && !role.includeWhen
}
