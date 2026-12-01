import type { Role } from './templates'

export function publicFormRoles(roles: Role[]) {
  const firstOrder = Math.min(...roles.map((role, index) => role.order ?? index + 1))
  return roles.flatMap((role, index) => (role.order ?? index + 1) === firstOrder
    && (!role.action || role.action === 'signer') && !role.sms && !role.accessCode && !role.providerAuth
    && !role.witnesses && !role.unresolvedIdentity && !role.delegates && !role.includeWhen ? [index] : [])
}

export function unsupportedFormRole(roles: Role[]) {
  return roles.find(role => role.sms || role.accessCode || role.providerAuth === 'voice' || role.unresolvedIdentity || role.delegates)
}
