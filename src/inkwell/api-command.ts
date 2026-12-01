import type { Actor } from './model'

export function apiCredentialLabel(actor: Actor) {
  if (actor.oauth) return `oauth-grant:${actor.oauth.grantId}`
  if (actor.apiKeyId) return `api-key:${actor.apiKeyId}`
}

/** Receipts are separated by credential, even when credentials share a bound member. */
export const apiCommandActor = (actor: Actor) => actor.formId ? `form:${actor.formId}` : apiCredentialLabel(actor) ?? actor.agentId ?? actor.id
